// Keep only the skeleton and its motion clips from a rigged .glb: the body itself is modelled in
// src/character/avatar.ts.   node tools/strip-motion.mjs in.glb out.glb
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { meshopt, prune } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

const [, , input, output] = process.argv;
await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(input);
const root = doc.getRoot();
for (const node of root.listNodes()) { node.setMesh(null); node.setSkin(null); }
for (const list of [root.listMeshes(), root.listSkins(), root.listMaterials(), root.listTextures()]) list.forEach((x) => x.dispose());
root.listNodes().filter((n) => n.getName() === 'char1').forEach((n) => n.dispose());
await doc.transform(prune({ keepLeaves: true }), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
await io.write(output, doc);
