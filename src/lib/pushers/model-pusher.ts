import * as mgmtApi from "@agility/management-sdk";
import { getApiClient, state, getLoggerForGuid, recordSavedTarget } from "../../core/state";
import { PusherResult, FailureDetail } from "../../types/sourceData";
import { ModelMapper } from "lib/mappers/model-mapper";
import { Logs } from "core/logs";
import { preflightReport } from "../preflight/preflight-report";
import { keptTargetChanges } from "./kept-target-changes";
import ansiColors from "ansi-colors";
import { registerPendingModelDisable, targetSupportsModelVisibility } from "./pending-model-disables";

/**
 * Two Agility models can share a `referenceName` while differing in `contentDefinitionTypeID`
 * (e.g. a Content List vs. a Module/Component named "PromoBanner"). A name-only lookup conflates
 * them (the PROD-1505 / PROD-2211 type-blind-lookup family). This compares the model TYPE in
 * addition to the name. `contentDefinitionTypeID` is present in the pulled model JSON but not on the
 * SDK `Model` type, so we read it defensively; when either side lacks it (older pulls / fixtures) we
 * fall back to name-only matching.
 */
function modelTypeMatches(a: mgmtApi.Model, b: mgmtApi.Model): boolean {
  const aType = (a as any)?.contentDefinitionTypeID;
  const bType = (b as any)?.contentDefinitionTypeID;
  if (aType === undefined || aType === null || bType === undefined || bType === null) return true;
  return aType === bType;
}

/**
 * Human-readable model kind for messages.
 *
 * PROD-2315: per the SDK's ContentDefinitionTypeID enum, 0 = List (a content model backing a
 * container/content list — the common case) and 1 = SingleItem (a content model for a single
 * item) are BOTH content models; only 2 = Component (module/component) is the other kind. This
 * previously only recognized 1 as "content" and let 0 fall through to the internal `"type 0"`
 * label — which fired on most real collisions, since list-backed content models (0) are far more
 * common than single-item ones (1).
 */
function modelKindName(model: mgmtApi.Model): string {
  const t = (model as any)?.contentDefinitionTypeID;
  return t === 0 || t === 1 ? "content" : t === 2 ? "component" : `type ${t}`;
}

/**
 * PROD-2315: message for a cross-kind reference-name collision — a same-named model exists on both
 * sides but as different kinds (content vs component/module). Agility forbids content and component
 * models from sharing a reference name, so this can never be created; the user must reconcile it.
 */
function crossKindCollisionMessage(source: mgmtApi.Model, target: mgmtApi.Model, renamedTo?: string): string {
  // PROD-3449 #3: the target model in the way is mapped to a source model that was renamed, and this
  // run renamed it (preflight: would rename it), so the name is free on the next run.
  if (renamedTo) {
    return (
      `Model "${source.referenceName}" can't be created yet: the target's ${modelKindName(target)} model with that ` +
      `reference name is mapped to source model "${renamedTo}", ` +
      `${state.preflight ? "which a real sync renames" : "which this run renamed"}. ` +
      `Run the sync again to create it.`
    );
  }
  return (
    `Model "${source.referenceName}" is a ${modelKindName(source)} model on the source, but a ` +
    `${modelKindName(target)} model with that reference name already exists on the target. ` +
    `Agility does not allow content and component models to share a reference name — ` +
    `rename one of them (or remove the target model), then re-sync.`
  );
}

/**
 * PROD-2604: structural equality of two model definitions, ignoring everything that legitimately
 * differs between instances — the model `id`, each field's `fieldID` (a per-instance GUID),
 * `lastModifiedDate`, and the PhotoGallery field's per-instance gallery ID. Fields are paired by
 * `name`; every other field property and every remaining settings key must match. `null`,
 * `undefined` and `""` are treated as the same empty value because the pulled JSON and the API
 * response are not consistent about which one they use for blank descriptions.
 *
 * Used as a guard before any model write: when the two sides are already identical there is nothing
 * to push, whatever the dates say. A needless model save is not free — the server bumps the
 * lastModifiedDate of every container of that model, which the container pusher then reports as an
 * independent target edit ("target changed; use --overwrite") on the next pass.
 */
const STRUCTURE_IGNORED_FIELD_KEYS = new Set(["fieldID"]);
const STRUCTURE_IGNORED_SETTINGS_KEYS = new Set(["PhotoGalleryID"]);

function normalizeStructureValue(v: unknown): unknown {
  return v === null || v === undefined ? "" : v;
}

function sameStructureValue(a: unknown, b: unknown): boolean {
  const na = normalizeStructureValue(a);
  const nb = normalizeStructureValue(b);
  if (typeof na === "object" || typeof nb === "object") {
    return JSON.stringify(na) === JSON.stringify(nb);
  }
  return na === nb;
}

export function modelStructureMatches(source: mgmtApi.Model, target: mgmtApi.Model): boolean {
  if (!source || !target) return false;
  for (const key of ["referenceName", "displayName", "description"] as const) {
    if (!sameStructureValue((source as any)[key], (target as any)[key])) return false;
  }
  if (!modelTypeMatches(source, target)) return false;

  const sourceFields = source.fields || [];
  const targetFields = target.fields || [];
  if (sourceFields.length !== targetFields.length) return false;

  for (const sourceField of sourceFields) {
    const targetField = targetFields.find((f) => f?.name === sourceField?.name);
    if (!targetField) return false;

    const keys = Array.from(new Set([...Object.keys(sourceField), ...Object.keys(targetField)]));
    for (const key of keys) {
      if (STRUCTURE_IGNORED_FIELD_KEYS.has(key) || key === "settings") continue;
      if (!sameStructureValue((sourceField as any)[key], (targetField as any)[key])) return false;
    }

    const sourceSettings = (sourceField as any).settings || {};
    const targetSettings = (targetField as any).settings || {};
    const settingKeys = Array.from(new Set([...Object.keys(sourceSettings), ...Object.keys(targetSettings)]));
    for (const key of settingKeys) {
      if (STRUCTURE_IGNORED_SETTINGS_KEYS.has(key)) continue;
      if (!sameStructureValue(sourceSettings[key], targetSettings[key])) return false;
    }
  }
  return true;
}

/**
 * Re-query the target for a model matching (referenceName, contentDefinitionTypeID).
 *
 * Used after a `saveModel` rejection to detect a false-negative — the SDK rethrows any failure as
 * "Unable to save the model." even when the API actually persisted the model (timeout-with-server-
 * completion, response-parse race, etc.). Returns the matching target model, or null if the re-query
 * fails or finds nothing. Matching by type avoids mistaking a same-name different-type collision for
 * a recovered save.
 */
async function findTargetModelAfterSave(
  sourceModel: mgmtApi.Model,
  apiClient: mgmtApi.ApiClient,
  targetGuid: string
): Promise<mgmtApi.Model | null> {
  try {
    // includeDefaults + includeModules so both content models and module/component models are returned.
    const targetModels = await apiClient.modelMethods.getContentModules(true, targetGuid, true);
    return (
      (targetModels || []).find(
        (t) => t.referenceName === sourceModel.referenceName && modelTypeMatches(sourceModel, t)
      ) || null
    );
  } catch {
    return null;
  }
}

/**
 * Simple change detection for models
 */
export async function pushModels(sourceData: mgmtApi.Model[], targetData: mgmtApi.Model[]): Promise<PusherResult> {
  const models: mgmtApi.Model[] = sourceData || [];
  const { sourceGuid, targetGuid } = state;
  const logger = getLoggerForGuid(sourceGuid)!;

  const modelDefaults: string[] = [
    "richtextarea",
    "formbuilder",
    "agilitycss",
    "agilitycodetemplate",
    "agilityjavascript",
    "agilityformbuilder",
  ];

  if (!models || models.length === 0) {
    logger.log("INFO", "No models found to process.");
    return { status: "success", successful: 0, failed: 0, skipped: 0 };
  }

  const referenceMapper = new ModelMapper(sourceGuid, targetGuid);

  // PROD-1492: fail fast on stale duplicate model mappings. When a source model is deleted and
  // recreated (new ID, same reference name), the mapping ends up with two records sharing that name
  // — one pointing at the dead source model, one at the live one. The content-side lookup is
  // first-match-wins, so it can latch onto the dead record and SILENTLY skip that model's content
  // (no per-item log), after which every page referencing it fails with "No content mapping".
  // The ID-based rename guard below misses this because the two records have DIFFERENT source IDs
  // (a duplicate reference name, not a duplicate ID). Throw a "Model validation failed" error so the
  // orchestrator halts the sync before any partial push, rather than dropping content unnoticed.
  //
  // Scope the gate to duplicates that still matter: only halt when at least one of the conflicting
  // source IDs is still LIVE in this pull (i.e. present in `models`) — that is the PROD-1492 case
  // (dead record + live record, e.g. PromoBanner 46-dead / 48-live) where content would be dropped.
  // If EVERY record for a reference name points at a source model that no longer exists, the model
  // was deleted outright: there is no content of that type in the push and nothing references it, so
  // halting would be a false positive that blocks the whole sync over stale mapping residue. Ignore
  // those silently and continue.
  const liveSourceIDs = new Set<number>(models.map((m) => m.id));
  let duplicateMappings = referenceMapper
    .getDuplicateSourceReferenceNames()
    .filter((d) => d.sourceIDs.some((id) => liveSourceIDs.has(id)));

  // PROD-3449 #4: in an unscoped run the pull holds every source model, so a record whose source ID
  // isn't in it is for a model deleted on the source. When exactly one record for the name is live,
  // the dead ones are just leftovers: drop them (the target models they point at are not touched)
  // and carry on, instead of stopping the whole sync. A scoped run (--models, --pages, --containers)
  // can't tell deleted from out of scope, so it still stops.
  const scopedRun =
    !!(state.models && state.models.trim()) ||
    !!(state.modelsWithDeps && state.modelsWithDeps.trim()) ||
    !!(state.pages && state.pages.trim()) ||
    !!(state.containers && state.containers.trim());
  if (!scopedRun && duplicateMappings.length > 0) {
    const prunable = duplicateMappings.filter((d) => d.sourceIDs.filter((id) => liveSourceIDs.has(id)).length === 1);
    const deadIDs = prunable.reduce<number[]>(
      (ids, d) => ids.concat(d.sourceIDs.filter((id) => !liveSourceIDs.has(id))),
      []
    );
    const removed = referenceMapper.removeMappingsBySourceIDs(deadIDs, !state.preflight);
    for (const record of removed) {
      const detail =
        `${state.preflight ? "would remove" : "removed"} stale model mapping: source model ${record.sourceID} ` +
        `no longer exists on the source (target model ${record.targetID} "${record.targetReferenceName}" is left as is)`;
      logger.log("WARN", `[Model] ${record.sourceReferenceName}: ${detail}`);
      console.log(ansiColors.yellow(`⚠️  [Model] ${record.sourceReferenceName}: ${detail}`));
      // A mapping fix, not a model change: a warning, so it doesn't count as an update in the totals.
      if (state.preflight) preflightReport.recordWarning(`[Model] ${record.sourceReferenceName}: ${detail}`);
    }
    duplicateMappings = duplicateMappings.filter((d) => prunable.indexOf(d) === -1);
  }

  if (duplicateMappings.length > 0) {
    const detail = duplicateMappings
      .map((d) => `"${d.referenceName}" (source IDs: ${d.sourceIDs.join(", ")})`)
      .join("; ");
    throw new Error(
      `Model validation failed: duplicate model mapping detected for ${detail}. ` +
        `Two mapping records share a reference name but point at different source model IDs — ` +
        `this indicates a model that was deleted and recreated on the source, leaving a stale mapping. ` +
        `Continuing would silently skip that model's content and fail the pages that reference it. ` +
        `Stopping sync to avoid a partial push; remove the stale target model and re-sync. ` +
        `Please contact AgilityCMS Support to resolve this issue`
    );
  }

  const apiClient = getApiClient();

  let successful = 0;
  let failed = 0;
  let skipped = 0;
  const failureDetails: FailureDetail[] = [];

  let shouldCreateStub = [];
  let shouldUpdateFields = [];
  let shouldSkip: { model: mgmtApi.Model; reason: string }[] = [];
  let stubCreated = [];
  // PROD-2315: same reference name on both sides but a different kind (content vs component).
  const crossKindConflicts: { model: mgmtApi.Model; target: mgmtApi.Model; blockerSourceID?: number }[] = [];
  // PROD-3449 #3: source model ID -> its new reference name, for models this run renames on the target.
  const renamedThisRun = new Map<number, string>();
  const renamedTo = (conflict: { target: mgmtApi.Model; blockerSourceID?: number }): string | undefined => {
    const name = conflict.blockerSourceID == null ? undefined : renamedThisRun.get(conflict.blockerSourceID);
    return name && name.toLowerCase() !== conflict.target.referenceName.toLowerCase() ? name : undefined;
  };

  // PROD-2250: process source models that already have a mapping before brand-new
  // (unmapped) models. Reconciling existing target models first — using their known
  // mapping — avoids ordering issues where a net-new model is created before its
  // already-mapped dependencies have been reconciled, and keeps the mappings file
  // consistent. Each group preserves its original relative order; the mapper is
  // already loaded so the membership check is O(1). A clean run (empty mappings)
  // yields an empty existingMappedModels, so ordering/output is unchanged.
  const existingMappedModels: mgmtApi.Model[] = [];
  const newUnmappedModels: mgmtApi.Model[] = [];
  for (const sourceModel of models) {
    const isAlreadyMapped = sourceModel.id
      ? !!referenceMapper.getModelMappingByID(sourceModel.id, "source")
      : false;
    (isAlreadyMapped ? existingMappedModels : newUnmappedModels).push(sourceModel);
  }
  const orderedModels = [...existingMappedModels, ...newUnmappedModels];

  for (const sourceModel of orderedModels) {
    if (!sourceModel.id || !sourceModel.referenceName) {
      logger.model.skipped(
        sourceModel,
        "Model is missing required properties (id or referenceName), skipping",
        targetGuid
      );
      skipped++;
      continue;
    }

    const sourceMapping = referenceMapper.getModelMappingByID(sourceModel.id, "source");

    let targetModel: mgmtApi.Model = null;

    if (sourceMapping) {
      targetModel = targetData.find((targetModel) => targetModel.id === sourceMapping.targetID) || null;
    }

    const modelLastModifiedDate = new Date(sourceModel.lastModifiedDate);
    const targetLastModifiedDate = targetModel ? new Date(targetModel.lastModifiedDate) : null;
    const mappingLastModifiedDate = sourceMapping ? new Date(sourceMapping.targetLastModifiedDate) : null;
    // PROD-2604: "has the source changed" must be answered against the source date the mapping
    // recorded at the last sync — the same way hasTargetChanged below (and content-item versions)
    // work. Comparing against the TARGET model's date instead made whichever side was written last
    // look "changed" from the other direction, so alternating sync directions (reverse-sync, or a
    // pair synced both ways) rewrote every mapped model on every run. Fall back to the old
    // comparison only for mapping records that predate the sourceLastModifiedDate column.
    const mappingSourceLastModifiedDate = sourceMapping?.sourceLastModifiedDate
      ? new Date(sourceMapping.sourceLastModifiedDate)
      : null;
    const hasSourceChanged =
      mappingSourceLastModifiedDate && !isNaN(mappingSourceLastModifiedDate.getTime())
        ? modelLastModifiedDate > mappingSourceLastModifiedDate
        : modelLastModifiedDate > targetLastModifiedDate;
    const hasTargetChanged = targetLastModifiedDate > mappingLastModifiedDate;
    const sourceFieldCount = sourceModel?.fields?.length || 0;
    const targetFieldCount = targetModel?.fields?.length || 0;
    const fieldCountChanged = sourceFieldCount !== targetFieldCount;

    // TODO: we only care about the field count if the target model has NO fields and the source model has fields

    // Handle models that exist in target but have no mapping
    // This ensures downstream containers can find their model mappings
    const targetModelByReference = targetData.find(
      (targetModel) =>
        targetModel.referenceName === sourceModel.referenceName && modelTypeMatches(sourceModel, targetModel)
    );
    const existsInTargetWithoutMapping = !sourceMapping && targetModelByReference;
    if (existsInTargetWithoutMapping) {
      const includesDefault = modelDefaults.includes(sourceModel.referenceName.toLowerCase());

      if (includesDefault) {
        // Create the mapping for existing target models (ensures containers can reference them)
        referenceMapper.addMapping(sourceModel, targetModelByReference);
        // Add to skip list since model already exists and is up to date
        shouldSkip.push({ model: sourceModel, reason: "Skipping and adding default Agility mappings." });
        continue; // Skip remaining conditions - mapping is now created, no further action needed
      } else {
        targetModel = targetModelByReference;
        const targetMapping = targetModel.id ? referenceMapper.getModelMappingByID(targetModel.id, "target") : null;
        if (targetMapping && targetMapping.sourceID !== sourceModel.id) {
          logger.model.error(
            sourceModel,
            new Error(
              `A target model named "${sourceModel.referenceName}" exists but is not mapped to source ID ${sourceModel.id} (likely a rename or reassignment of the source model).`
            ),
            targetGuid
          );
          throw new Error(
            `Model validation failed: mapping inconsistency for model "${sourceModel.referenceName}" (ID: ${sourceModel.id}). ` +
              `A mapping exists for the target model, but the source model ID does not match — this likely indicates ` +
              `a rename or reassignment on the source. Stopping sync to avoid a partial push; review the model mappings and re-run. Please contact AgilityCMS Support to resolve this issue`
          );
        }

        // PROD-2211: the model exists on the target by (referenceName, type) but has no mapping row
        // (e.g. a prior create succeeded server-side yet was logged as a false-negative failure, or a
        // model adopted by referenceName without a mapping ever being written). Previously this branch
        // set `targetModel` but fell through every downstream condition (all gated on `sourceMapping`),
        // so the model was silently dropped — not created, skipped, or failed — and the wedge never
        // self-healed. Write the mapping now so downstream containers/content can translate and so
        // re-syncs converge.
        referenceMapper.addMapping(sourceModel, targetModel);
        shouldSkip.push({
          model: sourceModel,
          reason: "Model already exists on target without a mapping; mapping row created.",
        });
        continue;
      }
    }

    // PROD-2315: a target model with the same referenceName exists, but as a different KIND
    // (content vs component/module). modelTypeMatches() already excluded it from
    // targetModelByReference, so it would otherwise fall through to "create" and hit a guaranteed
    // server 409 (Agility forbids content + component models sharing a name). Because
    // targetModelByReference used modelTypeMatches — which returns true when either side's type is
    // unknown — crossKindTarget is non-null ONLY when both types are known and differ. Type-unknown
    // pulls are unaffected and keep today's behavior.
    const crossKindTarget =
      !sourceMapping && !targetModelByReference
        ? targetData.find((t) => t.referenceName === sourceModel.referenceName) || null
        : null;
    if (crossKindTarget) {
      // PROD-3449 #3: the source model it's mapped to, in case this run renames it out of the way.
      const blockerMapping = referenceMapper.getModelMappingByID(crossKindTarget.id, "target");
      crossKindConflicts.push({ model: sourceModel, target: crossKindTarget, blockerSourceID: blockerMapping?.sourceID });
      continue;
    }

    if (!sourceMapping && !targetModel) {
      shouldCreateStub.push(sourceModel);
      continue;
    }
    // PROD-2603: the mapping points at a target model that is no longer in the pulled target data
    // (deleted on the target). `new Date(x) > null` is true for any valid date, so this used to fall
    // into the update branch and saveModel was sent the dead target ID on every run. Treat it like a
    // target-side change: conflict unless --overwrite, which recreates the model (createNewModel ->
    // addMapping repoints the stale record).
    if (sourceMapping && !targetModel) {
      if (state.overwrite) {
        shouldCreateStub.push(sourceModel);
      } else {
        shouldSkip.push({
          model: sourceModel,
          reason: `Warning: mapped target model (ID: ${sourceMapping.targetID}) no longer exists on the target! Add \`--overwrite\` flag to recreate it.`,
        });
      }
      continue;
    }
    // PROD-2604: nothing to push when both sides are already structurally identical, whatever the
    // dates say — skip, and bring the mapping's recorded dates up to date so the next run is quiet.
    // This also covers a target-side date bump on an unchanged definition, which used to surface as a
    // "target model has changed" conflict. (In preflight the mapping file is never written.)
    if (sourceMapping && targetModel && modelStructureMatches(sourceModel, targetModel)) {
      if (!state.preflight && (hasSourceChanged || hasTargetChanged)) {
        referenceMapper.addMapping(sourceModel, targetModel);
      }
      shouldSkip.push({ model: sourceModel, reason: "Model structure is identical on both sides, skipping." });
      continue;
    }
    // if the mapping exists, and the source has changed, we need to update the fields
    // Added a special case for RichTextArea to handle the conflict scenario where the source has changed and the target has changed (first sync).
    // This will attempt to update the model, and write the mappings
    if (
      (sourceMapping && hasSourceChanged && !hasTargetChanged) ||
      (sourceMapping && fieldCountChanged && !hasTargetChanged)
    ) {
      shouldUpdateFields.push(sourceModel);
      continue;
    }

    if (sourceMapping && (hasTargetChanged || hasSourceChanged) && state.overwrite) {
      shouldUpdateFields.push(sourceModel);
      continue;
    }

    // Only the target changed: keep its version and warn (see kept-target-changes.ts)
    if (sourceMapping && hasTargetChanged && !hasSourceChanged) {
      const change = {
        type: "model" as const,
        name: sourceModel.referenceName,
        sourceID: sourceModel.id,
        targetID: targetModel?.id,
      };
      keptTargetChanges.record(change);
      console.warn(ansiColors.yellow(keptTargetChanges.formatLine(change)));
      shouldSkip.push({
        model: sourceModel,
        reason: "Target model changed since the last sync and the source didn't; kept the target's version.",
      });
      continue;
    }

    // if the mapping exists, and both sides have changed, we need to skip the model, not safe to update
    if (sourceMapping && hasTargetChanged) {
      shouldSkip.push({
        model: sourceModel,
        reason: "Warning: target model has changed! Add `--overwrite` flag to force update.",
      });
      continue;
    }

    // if the mapping exists, and the source and target have not changed, we need to skip the model
    if (sourceMapping && !hasSourceChanged && !hasTargetChanged && !state.overwrite) {
      shouldSkip.push({ model: sourceModel, reason: "Model has not changed, skipping." });
      continue;
    }

    if (sourceMapping && !hasSourceChanged && !hasTargetChanged) {
      shouldSkip.push({ model: sourceModel, reason: "Models have not changed, skipping." });
      continue;
    }
  }
  // Preflight (PROD-2203): report the planned model actions and skip all writes.
  // A "target has changed" skip is surfaced as a conflict since a real sync would
  // need --overwrite to proceed.
  if (state.preflight) {
    // PROD-2542: a real run would save the source definition, so content is validated against it.
    for (const model of shouldCreateStub) {
      preflightReport.record({ phase: "Models", action: "create", name: model.referenceName });
      recordSavedTarget("model", model.id, model, model.referenceName);
      // PROD-2914: a real run would create it enabled and disable it after the pages.
      if (model.isVisible === false) registerPendingModelDisable(model.id);
    }
    for (const model of shouldUpdateFields) {
      preflightReport.record({ phase: "Models", action: "update", name: model.referenceName });
      recordSavedTarget("model", model.id, model, model.referenceName);
      renamedThisRun.set(model.id, model.referenceName);
    }
    for (const { model, reason } of shouldSkip) {
      const isConflict = /target model has changed|no longer exists on the target/i.test(reason);
      preflightReport.record({
        phase: "Models",
        action: isConflict ? "conflict" : "skip",
        name: model.referenceName,
        detail: reason,
      });
    }
    // PROD-2315: preview cross-kind collisions as conflicts (a real run would fail them).
    for (const conflict of crossKindConflicts) {
      const { model, target } = conflict;
      preflightReport.record({
        phase: "Models",
        action: "conflict",
        name: model.referenceName,
        detail: crossKindCollisionMessage(model, target, renamedTo(conflict)),
      });
    }
    return {
      status: "success",
      successful: shouldCreateStub.length + shouldUpdateFields.length,
      failed: 0,
      skipped: shouldSkip.length,
      failureDetails: [],
    };
  }

  for (const model of shouldCreateStub) {
    const { result, error } = await createNewModel(model, referenceMapper, apiClient, targetGuid, logger);
    if (result === "created") {
      stubCreated.push(model);
    } else {
      failed++;
      failureDetails.push({
        name: model.referenceName,
        type: "model",
        // PROD-2315: surface the server's reason (e.g. the 409 detail) in the ERROR SUMMARY instead
        // of the generic message; the detail was previously only in the push-log file.
        error: error
          ? `Failed to create model "${model.referenceName}" (ID: ${model.id}): ${error}`
          : `Failed to create model "${model.referenceName}" (ID: ${model.id})`,
        guid: sourceGuid,
      });
    }
  }

  const modelsToUpdate = [...stubCreated, ...shouldUpdateFields];
  for (const model of modelsToUpdate) {
    const sourceMapping = referenceMapper.getModelMapping(model, "source");
    const result = await updateExistingModel(
      model,
      sourceMapping.targetID,
      referenceMapper,
      apiClient,
      targetGuid,
      logger
    );
    // PROD-2211: `updateExistingModel` returns the string "updated" | "failed". A bare `if (result)`
    // treats "failed" as truthy, so failed field-updates were counted as successes — the run reported
    // "N successful, 0 failed" with a green banner while models had genuinely failed. Compare
    // explicitly so the summary, ERROR SUMMARY, and exit status reflect reality.
    if (result === "updated") {
      successful++;
      renamedThisRun.set(model.id, model.referenceName);
    } else {
      failed++;
      failureDetails.push({
        name: model.referenceName,
        type: "model",
        error: `Failed to update model "${model.referenceName}" (target ID: ${sourceMapping.targetID})`,
        guid: sourceGuid,
      });
    }
  }

  for (const model of shouldSkip) {
    logger.model.skipped(model.model, model.reason, targetGuid);
    skipped++;
  }

  // PROD-2315: cross-kind reference-name collisions can never be created (Agility forbids content and
  // component models sharing a name). Fail them with an actionable message that reaches the ERROR
  // SUMMARY, rather than attempting a create that is guaranteed to 409.
  for (const conflict of crossKindConflicts) {
    const { model } = conflict;
    const message = crossKindCollisionMessage(model, conflict.target, renamedTo(conflict));
    logger.model.error(model, new Error(message), targetGuid);
    failed++;
    failureDetails.push({ name: model.referenceName, error: message, type: "model", guid: sourceGuid });
  }

  return {
    status: "success",
    successful,
    failed,
    skipped,
    failureDetails,
  };
}

/**
 * If we're creating a model, we need to create a stub, then update the fields
 * */
const createNewModel = async (
  model: mgmtApi.Model,
  referenceMapper: ModelMapper,
  apiClient: mgmtApi.ApiClient,
  targetGuid: string,
  logger: Logs
): Promise<{ result: "created" | "failed"; error?: string }> => {
  try {
    // process the model without fields
    const createPayload: mgmtApi.Model = {
      ...model,
      id: 0,
      fields: [], // no fields for a stub
    };
    // PROD-2914: a new model takes the source's `isVisible`, but not yet. On a new target every
    // placement on a page counts as new, so a model created disabled would get this run's pages
    // that use it rejected. It's created enabled (left out, the API defaults a new model to
    // enabled), and the component availability phase disables it after the pages through
    // model/{id}/visibility. A target without that route gets the source's value on create, as
    // before, since nothing could disable the model later.
    const deferDisable = model.isVisible === false && (await targetSupportsModelVisibility(apiClient, targetGuid));
    if (deferDisable) delete createPayload.isVisible;

    const newModel = await apiClient.modelMethods.saveModel(createPayload, targetGuid);
    logger.model.created(model, "created", targetGuid);
    referenceMapper.addMapping(model, newModel);
    if (deferDisable) registerPendingModelDisable(model.id);
    return { result: "created" };
  } catch (error: any) {
    // PROD-2211: saveModel can reject even though the API created the model server-side. Before
    // declaring failure — which leaves the mapping file without a row and wedges future syncs —
    // re-query the target. If a model with the matching (referenceName, type) now exists, the stub
    // create really succeeded: write the mapping and report created.
    const recovered = await findTargetModelAfterSave(model, apiClient, targetGuid);
    if (recovered) {
      logger.model.created(model, "created", targetGuid);
      referenceMapper.addMapping(model, recovered);
      if (model.isVisible === false && recovered.isVisible !== false) registerPendingModelDisable(model.id);
      return { result: "created" };
    }
    logger.model.error(model, error, targetGuid);
    // PROD-2315: return the server's message so the caller can surface it in the ERROR SUMMARY.
    return { result: "failed", error: error?.message ? String(error.message) : undefined };
  }
};

/**
 * Update an existing model in the target instance
 */
async function updateExistingModel(
  sourceModel: mgmtApi.Model,
  targetID: number,
  referenceMapper: ModelMapper,
  apiClient: mgmtApi.ApiClient,
  targetGuid: string,
  logger: Logs
): Promise<"updated" | "failed"> {
  try {
    // PROD-2914: `isVisible` (whether a component is disabled) belongs to the target instance, so an
    // update never sends it: left out, the API keeps the target's value. A model created this run
    // gets the source's value after the pages (see createNewModel).
    const updatePayload: mgmtApi.Model = {
      ...sourceModel,
      id: targetID,
    };
    delete updatePayload.isVisible;

    const updatedModel = await apiClient.modelMethods.saveModel(updatePayload, targetGuid);
    logger.model.updated(sourceModel, "updated", targetGuid);
    referenceMapper.addMapping(sourceModel, updatedModel);
    // PROD-2542: content later in this run is validated against what was saved, not the pulled
    // target (the payload stands in if the response omits the fields).
    recordSavedTarget(
      "model",
      sourceModel.id,
      Array.isArray(updatedModel?.fields) ? updatedModel : updatePayload,
      sourceModel.referenceName
    );
    return "updated";
  } catch (error: any) {
    // PROD-2211: saveModel can reject even though the field update was persisted server-side. Re-query
    // the target; treat it as a recovered update ONLY when the saved field set matches the source
    // (field count). A genuine reject — e.g. a 404 "Definition for setting X not found" — leaves the
    // fields unapplied, so the count won't match and it correctly stays a failure.
    const recovered = await findTargetModelAfterSave(sourceModel, apiClient, targetGuid);
    if (recovered && (recovered.fields?.length ?? 0) === (sourceModel.fields?.length ?? 0)) {
      logger.model.updated(sourceModel, "updated", targetGuid);
      referenceMapper.addMapping(sourceModel, recovered);
      recordSavedTarget("model", sourceModel.id, recovered, sourceModel.referenceName);
      return "updated";
    }
    logger.model.error(sourceModel, error, targetGuid);
    return "failed";
  }
}
