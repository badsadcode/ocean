// Builds the Saltwater Ledger skipper with BadCharacters (badsadcode/badcharacters).
// This file runs inside a BadCharacters checkout, not in this repo:
//   cp tools/skipper.badcharacters.ts ../badcharacters/tools/skipper.ts
//   cd ../badcharacters && npx tsx tools/skipper.ts out export stocky 7
//   cp out/skipper.glb out/skipper.badchar.json ../ocean/src/assets/models/
// `... out list` prints every clip the generator can make.
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomRecipe } from '../src/core/recipe';
import { generateCharacter } from '../src/core/character';
import { exportGlb } from '../src/export/gltf';

const [out = 'out', mode = 'export', style = 'stocky', seedArg = '7'] = process.argv.slice(2);
const rc = randomRecipe(Number(seedArg), style, 'casual', 'human');
rc.name = 'The Skipper';
const g = (id: string, color: string, color2 = '#222222') => ({ id, color, color2 });
const OIL = '#f2c230';
rc.outfit = {
  ...rc.outfit,
  hair: g('none', '#5a4030'),
  beard: g('full', '#6b4a32'),
  head: g('slouch', OIL, OIL),        // wide-brim sou'wester, in oilskin yellow
  mask: g('none', '#000'),
  top: g('coat', OIL, '#3a3a3a'),     // oilskin smock
  bottom: g('pants', OIL, '#3a3a3a'), // oilskin bib trousers
  legs: g('none', '#000'),
  feet: g('tallboots', '#2c3a2c', '#1a1a1a'), // wellies
  hands: g('gloves', '#e06a20', '#e06a20'),
  armor: g('none', '#000'),
  belt: g('none', '#000'),
  back: g('none', '#000'),
  neck: g('scarf', '#2a3f6a', '#2a3f6a'),
  prop: g('none', '#000'),
};
rc.body = { ...rc.body, height: 1.8, fat: 0.35, muscle: 0.55 };
const ch = generateCharacter(rc);
if (mode === 'list') {
  console.log(ch.clips.map((c: { name: string }) => c.name).join(' '));
  process.exit(0);
}
// The clips Character.ts uses (override with CLIPS=a,b,c).
const CLIPS = 'IdleNatural,IdleConfident,WalkHeavy,WalkDrunk,Run,Swim,Float,Craft,Saw,RaiseAnchor,DropAnchor,FishCast,FishIdle,FishReel,SearchLow';
const want = (process.env.CLIPS ?? CLIPS).split(',').filter(Boolean);
if (want.length) rc.mesh.clips = ch.clips.map((c: { name: string }) => c.name).filter((n: string) => want.includes(n));
const glb = exportGlb(want.length ? generateCharacter(rc) : ch);
mkdirSync(out, { recursive: true });
writeFileSync(`${out}/skipper.glb`, glb);
writeFileSync(`${out}/skipper.badchar.json`, JSON.stringify(rc, null, 2));
console.log(`skipper.glb ${(glb.length / 1024).toFixed(0)} KB, ${ch.stats.triangles} tris`);
