/**
 * Stemina's separation engine.
 *
 * A browser-only implementation of BS-RoFormer source separation: the model
 * runs on WebGPU where it can and on WebAssembly where it cannot, the spectral
 * transforms run in JavaScript workers, and nothing ever leaves the machine.
 *
 * The package is deliberately free of UI concerns — no React, no store, no DOM
 * beyond the platform APIs it needs — so it can be lifted into a different
 * front end, or a different project, unchanged.
 */

export {
  pipeline,
  type AudioToAudioPipeline,
  type GraphOutput,
  type LoadProgress,
  type LoadStage,
  type PipelineOptions,
  type PipelineTask,
  type SeparateInput,
  type SeparateOptions,
  type SeparationResult,
} from './pipeline';

export {
  BS_ROFORMER_SW_6STEM,
  DEFAULT_DTYPE,
  DEFAULT_MODEL_ID,
  getModel,
  listModels,
} from './registry';

export {
  AI_LAYER_PARAM,
  AI_LAYER_STORAGE_KEY,
  DEFAULT_AI_LAYER,
  AiLayerUnavailableError,
  buildDefaultAiLayer,
  diffusersLayer,
  getAiLayer,
  listAiLayers,
  onnxWebLayer,
  probeAiLayer,
  probeDiffusersLayer,
  rememberAiLayer,
  resolveAiLayer,
  type AiLayer,
  type AiLayerChoice,
  type AiLayerId,
  type AiLayerProbe,
  type AiLayerSource,
  type AiLayerStatus,
  type DiffusersLoader,
  type DiffusersRegistry,
} from './layers';

export {
  frameCount,
  frequencyBins,
  inputSpecShape,
  outputSpecShape,
  specTensorLength,
  type Device,
  type GraphIoNames,
  type ModelAttribution,
  type ModelContract,
  type ModelDtype,
  type ModelVariant,
  type StemId,
  type StftParams,
} from './contract';

export {
  detectCapabilities,
  handheldAdvisory,
  preferredDtype,
  type CapabilityReport,
  type CapabilityStatus,
  type MediaReport,
  type PlatformReport,
  type StorageReport,
  type WasmReport,
  type WebGpuReport,
} from './capability';

export {
  ModelDownloadError,
  type DownloadProgress,
  type ModelCacheEntry,
} from './cache/modelCache';

// Store-aware (offlibrary by default, legacy behind the rollback switch). The
// old names are kept so existing callers see the selected store.
export {
  deleteAllModels,
  deleteAllModels as evictAll,
  deleteModel,
  deleteModel as evictModel,
  inspectModel,
  inspectModel as inspectCache,
} from './cache/models';
export {
  MODEL_STORE_PARAM,
  MODEL_STORE_STORAGE_KEY,
  buildDefaultModelStore,
  resolveModelStore,
  type ModelStoreChoice,
  type ModelStoreKind,
} from './cache/modelStore';
export { modelStorageUsage } from './cache/offlibraryStore';
export { requestModelPersistence } from './cache/persist';

export { isOpfsAvailable, requestPersistence } from './cache/opfs';

export { segmentCount, type SeparationProgress } from './scheduler';

export { BAND_COUNT, bandEdges, bandEnergies } from './dsp/bandEnergy';

export {
  PEAK_BUCKET_SAMPLES,
  type StemPeaks,
  type StemResult,
  type StemSink,
} from './sink/stemSink';

export { MemoryStemSink } from './sink/memoryStemSink';
export { OpfsStemSink, type SessionManifest } from './sink/opfsStemSink';
export {
  deleteSavedSession,
  listSavedSessions,
  openSavedSession,
  pruneSavedSessions,
  readSampleBin,
  writeSavedBpm,
  writeSampleBin,
  type RestoredSession,
  type SavedBpm,
  type SavedSample,
  type SavedSession,
} from './sink/archive';

export {
  SessionCreationError,
  DEFAULT_GRAPH_OPTIMIZATION_LEVEL,
  type GraphOptimizationLevel,
  type SessionFallbackEvent,
  type SessionFallbackReason,
} from './runtime/session';

export {
  diagnostic,
  DiagnosticLog,
  formatDiagnostics,
  formatEntry,
  formatOffset,
  type DiagnosticData,
  type DiagnosticEntry,
  type DiagnosticLevel,
  type DiagnosticSink,
  type DiagnosticSource,
  type DiagnosticValue,
} from './diagnostics';

export type { LoadTimings } from './workers/protocol';

export { ForwardStft, reflectIndex } from './dsp/stft';
export { InverseStft } from './dsp/istft';

export {
  availableFormats,
  describeFormat,
  encodeStem,
  EXPORT_FORMATS,
  safeBaseName,
  safeLabel,
  sampleFileName,
  stemFileName,
  type EncodeOptions,
  type ExportFormat,
  type ExportFormatDescriptor,
} from './encode/audioExport';

export {
  abletonProjectFileName,
  createAbletonProject,
  type AbletonProjectEntry,
  type AbletonProjectOptions,
} from './encode/abletonProject';
export { createZip, zipFileName, type ZipEntry, type ZipOptions } from './encode/zip';

export {
  clampRegion,
  findZeroCrossing,
  regionLength,
  regionSeconds,
  snapRegion,
  SNAP_RADIUS,
  toMono,
  type Region,
} from './edit/region';

export {
  applyFadeIn,
  applyFadeOut,
  DEFAULT_FADE_MS,
  fadeSamples,
  measureSlice,
  readSlice,
  type Slice,
  type SliceOptions,
} from './edit/slice';

export {
  fetchReference,
  REFERENCE_URL,
  runParity,
  type CheckResult,
  type ParityProgress,
  type ParityReport,
  type ParityStage,
} from './qa/parity';

export { readNpy, readNpz, type NpyArray } from './qa/npz';
