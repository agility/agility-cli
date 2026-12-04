import { fileOperations } from "../../core";
import { getSavedTarget } from "../../core/state";
import * as mgmtApi from "@agility/management-sdk";

interface ModelMapping {
  sourceGuid: string;
  targetGuid: string;
  sourceID: number;
  targetID: number;
  sourceReferenceName?: string;
  targetReferenceName?: string;
  sourceLastModifiedDate: string;
  targetLastModifiedDate: string;
}

export class ModelMapper {
  private fileOps: fileOperations;
  private sourceGuid: string;
  private targetGuid: string;
  private mappings: ModelMapping[];
  private directory: string;

  constructor(sourceGuid: string, targetGuid: string) {
    this.sourceGuid = sourceGuid;
    this.targetGuid = targetGuid;
    this.directory = "models";
    // this will provide access to the /agility-files/{GUID} folder
    this.fileOps = new fileOperations(targetGuid);
    this.mappings = this.loadMapping();
  }

  getModelMapping(model: mgmtApi.Model, type: "source" | "target"): ModelMapping | null {
    const mapping = this.mappings.find((m: ModelMapping) =>
      type === "source" ? m.sourceID === model.id : m.targetID === model.id
    );
    if (!mapping) return null;
    return mapping;
  }

  getModelMappingByID(id: number, type: "source" | "target"): ModelMapping | null {
    const mapping = this.mappings.find((m: ModelMapping) =>
      type === "source" ? m.sourceID === id : m.targetID === id
    );
    if (!mapping) return null;
    return mapping;
  }

  getModelMappingByReferenceName(referenceName: string, type: "source" | "target"): ModelMapping | null {
    //do a case-insensitive search for the referenceName
    const refNameLower = referenceName.toLowerCase();

    const mapping = this.mappings.find((m: ModelMapping) =>
      type === "source"
        ? m.sourceReferenceName.toLowerCase() === refNameLower
        : m.targetReferenceName.toLowerCase() === refNameLower
    );
    if (!mapping) return null;
    return mapping;
  }

  /**
   * PROD-1492: detect stale duplicate model mappings — two or more records that share a source
   * `referenceName` but point at different source IDs. This happens when a source model is deleted
   * and recreated (new ID, same reference name): the dead record lingers in the mapping alongside
   * the live one. Because the content-side lookup (`getModelMappingByReferenceName`) is first-match-
   * wins, it can latch onto the dead record, fail to read its (deleted) source model, and silently
   * skip that model's content — after which every page referencing it fails. An Agility instance
   * cannot have two models with the same reference name, so any such duplicate in the mapping is
   * corruption, never a legitimate state.
   *
   * Returns one entry per offending reference name with its conflicting source IDs; empty when clean.
   */
  getDuplicateSourceReferenceNames(): { referenceName: string; sourceIDs: number[] }[] {
    // Group by lowercased reference name using a plain object + arrays (no Map/Set iteration,
    // which would need tsconfig `downlevelIteration` this project doesn't enable).
    const groups: Record<string, { referenceName: string; sourceIDs: number[] }> = {};
    for (const m of this.mappings) {
      if (!m.sourceReferenceName) continue;
      const key = m.sourceReferenceName.toLowerCase();
      if (!groups[key]) {
        groups[key] = { referenceName: m.sourceReferenceName, sourceIDs: [] };
      }
      if (groups[key].sourceIDs.indexOf(m.sourceID) === -1) {
        groups[key].sourceIDs.push(m.sourceID);
      }
    }

    const duplicates: { referenceName: string; sourceIDs: number[] }[] = [];
    for (const key of Object.keys(groups)) {
      const entry = groups[key];
      if (entry.sourceIDs.length > 1) {
        duplicates.push({
          referenceName: entry.referenceName,
          sourceIDs: entry.sourceIDs.slice().sort((a, b) => a - b),
        });
      }
    }
    return duplicates;
  }

  getMappedEntity(mapping: ModelMapping, type: "source" | "target"): mgmtApi.Model | null {
    if (!mapping) return null;
    // Something saved to the target earlier in this run is newer than the pulled copy on disk.
    if (type === "target") {
      const saved = getSavedTarget("model", mapping.sourceID);
      if (saved) return saved;
    }
    //fetch the model from the file system based on source or target GUID
    const guid = type === "source" ? mapping.sourceGuid : mapping.targetGuid;
    const modelID = type === "source" ? mapping.sourceID : mapping.targetID;

    const fileOps = new fileOperations(guid);
    const modelData = fileOps.readJsonFile(`models/${modelID}.json`);
    if (!modelData) return null;
    return modelData as mgmtApi.Model;
  }

  addMapping(sourceModel: mgmtApi.Model, targetModel: mgmtApi.Model) {
    const targetMapping = this.getModelMapping(targetModel, "target");
    const sourceMapping = this.getModelMapping(sourceModel, "source");

    if (targetMapping && sourceMapping && targetMapping !== sourceMapping) {
      throw new Error(
        `Invalid Mappings detected! Source model ID: ${sourceModel.id}, Target model ID: ${targetModel.id}`
      );
    }

    if (targetMapping) {
      this.updateMapping(sourceModel, targetModel, targetMapping);
    } else if (sourceMapping) {
      // PROD-2603: the source model already has a record but its target is gone (the pusher
      // recreated it under --overwrite). Repoint the existing record instead of appending a second
      // one for the same source ID.
      sourceMapping.sourceGuid = this.sourceGuid;
      sourceMapping.targetGuid = this.targetGuid;
      sourceMapping.targetID = targetModel.id;
      sourceMapping.sourceReferenceName = sourceModel.referenceName;
      sourceMapping.targetReferenceName = targetModel.referenceName;
      sourceMapping.sourceLastModifiedDate = sourceModel.lastModifiedDate;
      sourceMapping.targetLastModifiedDate = targetModel.lastModifiedDate;
    } else {
      const newMapping: ModelMapping = {
        sourceGuid: this.sourceGuid,
        targetGuid: this.targetGuid,
        sourceID: sourceModel.id,
        targetID: targetModel.id,
        sourceReferenceName: sourceModel.referenceName,
        targetReferenceName: targetModel.referenceName,
        sourceLastModifiedDate: sourceModel.lastModifiedDate,
        targetLastModifiedDate: targetModel.lastModifiedDate,
      };

      this.mappings.push(newMapping);
    }

    this.saveMapping();
  }

  updateMapping(sourceModel: mgmtApi.Model, targetModel: mgmtApi.Model, mapping: ModelMapping) {
    if (targetModel.id !== mapping.targetID) {
      throw new Error(
        `Invalid items trying to be mapped! Source model ID: ${sourceModel.id}, Target model ID: ${targetModel.id}`
      );
    }
    mapping.sourceGuid = this.sourceGuid;
    mapping.targetGuid = this.targetGuid;
    mapping.sourceID = sourceModel.id;
    mapping.targetID = targetModel.id;
    mapping.sourceReferenceName = sourceModel.referenceName;
    mapping.targetReferenceName = targetModel.referenceName;
    mapping.sourceLastModifiedDate = sourceModel.lastModifiedDate;
    mapping.targetLastModifiedDate = targetModel.lastModifiedDate;
    this.saveMapping();
  }

  /**
   * PROD-3449 #4: drop the records for these source model IDs (models deleted on the source).
   * Returns the removed records. Saves the file unless `persist` is false (preflight).
   */
  removeMappingsBySourceIDs(sourceIDs: number[], persist = true): ModelMapping[] {
    const ids = new Set(sourceIDs);
    const removed = this.mappings.filter((m) => ids.has(m.sourceID));
    if (removed.length === 0) return removed;
    this.mappings = this.mappings.filter((m) => !ids.has(m.sourceID));
    if (persist) this.saveMapping();
    return removed;
  }

  loadMapping() {
    const mapping = this.fileOps.getMappingFile(this.directory, this.sourceGuid, this.targetGuid);
    return mapping;
  }

  saveMapping() {
    this.fileOps.saveMappingFile(this.mappings, this.directory, this.sourceGuid, this.targetGuid);
  }

  hasSourceChanged(sourceModel: mgmtApi.Model | null | undefined) {
    if (!sourceModel) return false;
    const mapping = this.getModelMapping(sourceModel, "source");
    if (!mapping) return false;

    const sourceDate = new Date(sourceModel.lastModifiedDate);
    const mappedDate = new Date(mapping.sourceLastModifiedDate);

    return sourceDate > mappedDate;
  }

  hasTargetChanged(targetModel: mgmtApi.Model | null | undefined) {
    if (!targetModel) return false;
    const mapping = this.getModelMapping(targetModel, "target");
    if (!mapping) return false;
    const targetDate = new Date(targetModel.lastModifiedDate);
    const mappedDate = new Date(mapping.targetLastModifiedDate);
    return targetDate > mappedDate;
  }
}
