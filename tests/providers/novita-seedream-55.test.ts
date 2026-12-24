import { expect, it, vi } from 'vitest';
import { createNovitaProvider } from '../../src/index.ts';
import { buildSeedream55Request as build, NOVITA_SEEDREAM_55_MODEL } from '../../src/providers/novita/seedream-5-5.ts';

const base = { prompt: 'poster', image: ['https://example.test/poster.jpg'] };
it('maps image dimensions and requests transparent PNG without modifying ordinary defaults', () => {
  expect(build({ ...base, size: '2K', aspectRatio: '9:16', background: 'transparent' }))
    .toMatchObject({ size: '1584x2816', output_format: 'png', background: 'transparent' });
  expect(build({ ...base, size: '1.5K', aspectRatio: '16:9' }).size).toBe('2048x1152');
  expect(build({ ...base, size: '1920x1080' }).size).toBe('1920x1080');
  expect(() => build({ ...base, textRecognition: true })).toThrow('文字识别');
  expect(() => build({ ...base, layerDecomposition: true, image: [] })).toThrow('原图');
  expect(() => build({ ...base, seed: 0 })).toThrow('随机种子');
});
it('preserves layer order, geometry and OCR including duplicate URLs', async () => {
  const url = 'https://example.test/layer.png';
  const fetch = vi.fn<typeof globalThis.fetch>(async target => String(target) === url ? new Response(new Uint8Array([1])) : Response.json({data:[
    { url, z_index: 1, name: 'title', bounding_box: [0,0,12,20], text_recognition: { text: 'Hello' } },
    { url, z_index: 0, name: 'base' },
  ]}));
  const provider = createNovitaProvider({ apiKey:'test', fetch });
  const result = await provider.imageModel(NOVITA_SEEDREAM_55_MODEL).doGenerate!({
    prompt: 'split', n: 1, files: undefined, mask: undefined, size: undefined, aspectRatio: undefined, seed: undefined,
    providerOptions: { novita: { input: { ...base, layerDecomposition: true, textRecognition: true } } },
  });
  const body = JSON.parse(String(fetch.mock.calls[0][1]?.body));
  expect(body).not.toHaveProperty('background');
  expect(body).toMatchObject({ layer_decomposition:true, layer_decomposition_options:{text_recognition:true} });
  expect(result.images).toHaveLength(2);
  expect(result.providerMetadata?.novita?.images).toMatchObject([{z_index:0},{z_index:1, text_recognition:{text:'Hello'}}]);
});
