/** Where our own copy of Tilawa's files is served. Written by scripts/fetch-tilawa-assets.mjs. */
export const TILAWA_VERSION = "2.5.1";
export const TILAWA_ASSET_PATH = `/tilawa/${TILAWA_VERSION}/`;
export const ORT_ASSET_PATH = `${TILAWA_ASSET_PATH}runtime/ort/1.30.0/`;
/** The tap that copies microphone samples to the page. A file of ours, so no blob: script is needed. */
export const PCM_TAP_PATH = "/audio-worklets/pcm-tap.js";
