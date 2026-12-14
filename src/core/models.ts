// Character models (BadCharacters skipper, BadZoo cat).
//
// Each GLB is inlined by Vite into its own lazily loaded JS chunk (`?inline`)
// and parsed in memory. That keeps the game a plain bundle of .js/.css files
// with no model fetches, so it runs from hosts that won't serve .glb files.

import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';

const SOURCES = {
  skipper: () => import('../assets/models/skipper.glb?inline'),
  cat: () => import('../assets/models/ship-cat.glb?inline'),
};

export type ModelName = keyof typeof SOURCES;

export async function loadModel(name: ModelName): Promise<GLTF> {
  const { default: uri } = await SOURCES[name]();
  const b64 = uri.slice(uri.indexOf(',') + 1);
  const raw = atob(b64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return new GLTFLoader().parseAsync(bytes.buffer, '');
}
