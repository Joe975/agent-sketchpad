// Builds a tiny binary glTF for tests: a textured box with an optional one-second turn animation.
import zlib from 'node:zlib';

function png(width, height, rgba) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 6; // 8-bit RGBA
  const rows = [];
  for (let y = 0; y < height; y++) rows.push(Buffer.from([0]), Buffer.from(rgba.slice(y * width * 4, (y + 1) * width * 4)));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

/** A box `size` metres across, Y up. With `animation`, node 0 turns a quarter turn about Y over one second. */
export function makeGlb({ size = 0.5, animation = true, clipName = 'Turn' } = {}) {
  const h = size / 2;
  const faces = [
    [[1, 0, 0], [[h, -h, h], [h, -h, -h], [h, h, -h], [h, h, h]]],
    [[-1, 0, 0], [[-h, -h, -h], [-h, -h, h], [-h, h, h], [-h, h, -h]]],
    [[0, 1, 0], [[-h, h, h], [h, h, h], [h, h, -h], [-h, h, -h]]],
    [[0, -1, 0], [[-h, -h, -h], [h, -h, -h], [h, -h, h], [-h, -h, h]]],
    [[0, 0, 1], [[-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h]]],
    [[0, 0, -1], [[h, -h, -h], [-h, -h, -h], [-h, h, -h], [h, h, -h]]],
  ];
  const positions = [], normals = [], uvs = [], indices = [];
  faces.forEach(([normal, corners], f) => {
    corners.forEach((corner) => { positions.push(...corner); normals.push(...normal); });
    uvs.push(0, 1, 1, 1, 1, 0, 0, 0);
    indices.push(f * 4, f * 4 + 1, f * 4 + 2, f * 4, f * 4 + 2, f * 4 + 3);
  });
  const texture = png(2, 2, [230, 120, 40, 255, 40, 140, 220, 255, 40, 140, 220, 255, 230, 120, 40, 255]);
  const pieces = [];
  let offset = 0;
  const add = (buffer) => {
    const view = { buffer: 0, byteOffset: offset, byteLength: buffer.length };
    pieces.push(buffer);
    offset += buffer.length;
    const pad = (4 - (offset % 4)) % 4;
    if (pad) { pieces.push(Buffer.alloc(pad)); offset += pad; }
    return view;
  };
  const f32 = (values) => Buffer.from(new Float32Array(values).buffer);
  const bufferViews = [add(f32(positions)), add(f32(normals)), add(f32(uvs)), add(Buffer.from(new Uint16Array(indices).buffer)), add(texture)];
  const accessors = [
    { bufferView: 0, componentType: 5126, count: 24, type: 'VEC3', min: [-h, -h, -h], max: [h, h, h] },
    { bufferView: 1, componentType: 5126, count: 24, type: 'VEC3' },
    { bufferView: 2, componentType: 5126, count: 24, type: 'VEC2' },
    { bufferView: 3, componentType: 5123, count: indices.length, type: 'SCALAR' },
  ];
  const json = {
    asset: { version: '2.0', generator: 'sketchpad test fixture' },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: 'Box', mesh: 0 }],
    meshes: [{ name: 'Box', primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{ name: 'Painted', pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 1 } }],
    textures: [{ source: 0, sampler: 0 }], samplers: [{ magFilter: 9728, minFilter: 9728 }],
    images: [{ bufferView: 4, mimeType: 'image/png' }],
    accessors, bufferViews,
  };
  if (animation) {
    const s = Math.SQRT1_2;
    bufferViews.push(add(f32([0, 1])), add(f32([0, 0, 0, 1, 0, s, 0, s])));
    accessors.push({ bufferView: 5, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1] },
      { bufferView: 6, componentType: 5126, count: 2, type: 'VEC4' });
    json.animations = [{ name: clipName, samplers: [{ input: 4, output: 5, interpolation: 'LINEAR' }],
      channels: [{ sampler: 0, target: { node: 0, path: 'rotation' } }] }];
  }
  const bin = Buffer.concat(pieces);
  json.buffers = [{ byteLength: bin.length }];
  let text = Buffer.from(JSON.stringify(json));
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + text.length + 8 + bin.length, 8);
  const chunkHeader = (length, type) => { const b = Buffer.alloc(8); b.writeUInt32LE(length, 0); b.writeUInt32LE(type, 4); return b; };
  return Buffer.concat([header, chunkHeader(text.length, 0x4e4f534a), text, chunkHeader(bin.length, 0x004e4942), bin]);
}
