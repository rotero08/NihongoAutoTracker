/**
 * The NihongoTracker server rules for `POST /logs` (createLog, the Log and
 * Media models), written from its public source, so payloads can be checked
 * without the server.
 */
const LOG_TYPES = ['light-novel', 'reading', 'anime', 'vn', 'video', 'manga', 'audio', 'movie', 'tv show', 'other', 'game', 'book'];
const MEDIA_TYPES = ['anime', 'manga', 'light-novel', 'vn', 'video', 'movie', 'tv show', 'game', 'book'];

const positive = (v: unknown) => typeof v === 'number' && v > 0;

/** The reason the server would refuse this body, or null. `known` = media ids it already has. */
export function serverRejects(payload: any, known = new Set<string>()): string | null {
  const body = JSON.parse(JSON.stringify(payload));
  const { type, mediaId, mediaData } = body;
  if (!LOG_TYPES.includes(type)) return `type ${type}`;
  if (mediaId !== undefined && (mediaId === 'web-video' || mediaId === 'web-reading' || String(mediaId).startsWith('trakt:'))) {
    return `placeholder mediaId ${mediaId}`;
  }
  if (!known.has(mediaId) && !['audio', 'other', 'video'].includes(type) && mediaId && mediaData) {
    if (!MEDIA_TYPES.includes(type)) return `no media model for ${type}`;
    if (typeof mediaData.contentTitleNative !== 'string' || !mediaData.contentTitleNative) return 'media without a native title';
    const description = mediaData.description;
    if (description !== undefined && !(Array.isArray(description) && description.every((d: any) => ['eng', 'jpn', 'spa'].includes(d?.language)))) {
      return 'media description';
    }
  }
  if (body.volume !== undefined && !(body.volume >= 1)) return 'volume';
  const timeRequired = ['video', 'movie', 'audio', 'other'].includes(type)
    || (['reading', 'light-novel'].includes(type) && !positive(body.chars) && !positive(body.pages));
  if (timeRequired && (body.time === undefined || body.time === null)) return 'time';
  if (!Number.isInteger(body.time) || body.time < 0) return `time ${body.time}`;
  if (Number.isNaN(Date.parse(body.date))) return 'date';
  return null;
}
