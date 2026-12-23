/**
 * Media in the cloud: Alibaba Cloud Model Studio (DashScope). The models Media uses there, what each
 * accepts and what it costs. Prices are Model Studio's list prices in USD for the Singapore region
 * (international deployment), December 2026; the bill on the user's Alibaba account is what counts.
 */

/** Where to make a key (Singapore: keys are bound to their region). */
export const CLOUD_CONSOLE_URL = 'https://modelstudio.console.alibabacloud.com/ap-southeast-1/settings/api-key';
/** The DashScope domain every Singapore key works with (no new features after 30 Sep 2026; a workspace host replaces it). */
export const CLOUD_DEFAULT_HOST = 'dashscope-intl.aliyuncs.com';

export const CLOUD_IMAGE_MODEL = 'qwen-image-3.0';
/** Wan 3.0 makes video from text or from a first frame; Wan 2.6 Flash only from a first frame, for less. */
export const CLOUD_VIDEO_MODELS = ['wan3.0-video', 'wan2.6-i2v-flash'] as const;
export type CloudVideoModel = (typeof CLOUD_VIDEO_MODELS)[number];
/** How the window names each model. */
export const CLOUD_MODEL_LABELS: Record<string, string> = { 'wan3.0-video': 'Wan 3.0', 'wan2.6-i2v-flash': 'Wan 2.6 Flash', 'qwen-image-3.0': 'Qwen-Image 3.0' };
export const VIDEO_RESOLUTIONS = ['480P', '720P', '1080P'] as const;
export type VideoResolution = (typeof VIDEO_RESOLUTIONS)[number];
export const VIDEO_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'adaptive'] as const;
export type VideoRatio = (typeof VIDEO_RATIOS)[number];
/** The lengths Media offers (the API takes any whole number of seconds within the model's limits). */
export const VIDEO_DURATIONS = [5, 10, 15] as const;

export interface MediaVideoOptions {
  /** Default wan3.0-video. */
  model?: CloudVideoModel;
  resolution: VideoResolution;
  /** Wan 3.0 only; Wan 2.6 Flash keeps the first frame's shape. */
  ratio: VideoRatio;
  /** Seconds. */
  duration: number;
  /** A soundtrack made with the video (default on). Free on Wan 3.0; Wan 2.6 Flash charges twice as much for it. */
  audio?: boolean;
}

export const VIDEO_LIMITS: Record<CloudVideoModel, { min: number; max: number; resolutions: readonly VideoResolution[]; needsImage: boolean }> = {
  'wan3.0-video': { min: 2, max: 30, resolutions: VIDEO_RESOLUTIONS, needsImage: false },
  'wan2.6-i2v-flash': { min: 2, max: 15, resolutions: ['720P', '1080P'], needsImage: true },
};

/** USD per second of video made. */
const VIDEO_PRICES: Record<CloudVideoModel, { audio: Partial<Record<VideoResolution, number>>; silent: Partial<Record<VideoResolution, number>> }> = {
  'wan3.0-video': { audio: { '480P': 0.05, '720P': 0.1, '1080P': 0.2 }, silent: { '480P': 0.05, '720P': 0.1, '1080P': 0.2 } },
  'wan2.6-i2v-flash': { audio: { '720P': 0.05, '1080P': 0.075 }, silent: { '720P': 0.025, '1080P': 0.0375 } },
};
/** USD per image made, and per image given to edit. */
const IMAGE_PRICE = { output: 0.03, input: 0.003 };

/** The cloud model a request runs on. */
export function cloudModel(kind: 'image' | 'edit' | 'video', video?: Pick<MediaVideoOptions, 'model'>): string {
  return kind === 'video' ? (video?.model ?? 'wan3.0-video') : CLOUD_IMAGE_MODEL;
}

/**
 * What a cloud request should cost, in USD, before it starts (model × resolution × seconds for a
 * video; per image otherwise). Null when the model can't make it as asked (a resolution or length it
 * doesn't offer, Wan 2.6 Flash without a first frame).
 */
export function cloudCost(request: { kind: 'image' | 'edit' | 'video'; video?: MediaVideoOptions; image?: boolean }): { model: string; usd: number } | null {
  const model = cloudModel(request.kind, request.video);
  if (request.kind !== 'video') return { model, usd: round(IMAGE_PRICE.output + (request.kind === 'edit' ? IMAGE_PRICE.input : 0)) };
  const v = request.video;
  const limits = VIDEO_LIMITS[model as CloudVideoModel];
  if (!v || !limits || (limits.needsImage && !request.image)) return null;
  if (!Number.isInteger(v.duration) || v.duration < limits.min || v.duration > limits.max) return null;
  const perSecond = VIDEO_PRICES[model as CloudVideoModel][v.audio === false ? 'silent' : 'audio'][v.resolution];
  return perSecond == null ? null : { model, usd: round(perSecond * v.duration) };
}

const round = (usd: number) => Math.round(usd * 10000) / 10000;
