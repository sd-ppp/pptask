import { expect, it, vi } from 'vitest';
import { createNovitaProvider } from '../../src/index.ts';

const id = 'gemini-nano-banana-3';
const options = {
  prompt: 'An orange cat', n: 1, size: undefined, aspectRatio: undefined, seed: undefined,
  files: undefined, mask: undefined, providerOptions: {},
};

it('sends Nano Banana 3 via Gemini, omits auto aspect ratio and routes 8K edits to v1beta', async () => {
  const fetchMock = vi.fn<typeof fetch>(async () => Response.json({
    candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'BA==' } }] } }],
    usageMetadata: { promptTokenCount: 16, candidatesTokenCount: 1120 },
  }));
  const provider = createNovitaProvider({ apiKey: 'test', fetch: fetchMock });
  const model = provider.imageModel(id);
  const description = await provider.describe(model);
  expect(description.defaultInput).toMatchObject({ aspectRatio: 'auto', imageSize: '1K' });
  expect(description.defaultInput).not.toHaveProperty('mask');
  expect(description.inputSchema).not.toHaveProperty('properties.mask');
  expect(description.defaultInput).not.toHaveProperty('includeTextResponse');
  expect(description.inputSchema).not.toHaveProperty('properties.includeTextResponse');
  const result = await model.doGenerate!({ ...options, providerOptions: { novita: { input: { includeTextResponse: true, aspectRatio: 'auto', imageSize: '1K' } } } });
  expect(result.images).toEqual([new Uint8Array([4])]);
  expect(result.providerMetadata?.novita).toMatchObject({ usage: { candidatesTokenCount: 1120 } });
  expect(fetchMock.mock.calls[0][0]).toBe(`https://api.novita.ai/gemini/v1/models/${id}:generateContent`);
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
    contents: [{ role: 'user', parts: [{ text: 'An orange cat' }] }],
    generationConfig: { responseModalities: ['IMAGE'], imageConfig: { imageSize: '1K' } },
  });
  await model.doGenerate!({ ...options, providerOptions: { novita: { input: {
    responseModalities: ['TEXT', 'IMAGE'], imageSize: '8K', aspectRatio: '1:8', urls: ['data:image/png;base64,AQID'],
  } } } });
  expect(fetchMock.mock.calls[1][0]).toBe(`https://api.novita.ai/gemini/v1beta/models/${id}:generateContent`);
  expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toMatchObject({
    contents: [{ role: 'user', parts: [{ text: options.prompt }, { inlineData: { mimeType: 'image/png', data: 'AQID' } }] }],
    generationConfig: { responseModalities: ['IMAGE'], imageConfig: { imageSize: '8K', aspectRatio: '1:8' } },
  });
  await expect(provider.imageModel('gemini-nano-banana-2.1').doGenerate!({
    ...options, providerOptions: { novita: { input: { imageSize: '8K' } } },
  })).rejects.toThrow('imageSize');
  await expect(model.doGenerate!({ ...options, providerOptions: { novita: { input: { urls: Array(15).fill('AQID') } } } })).rejects.toThrow('14');
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('maps background, search, thinking, output format for Banana 3 only', async () => {
  const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ candidates: [{ content: { parts: [
    { inlineData: { mimeType: 'image/png', data: 'AQID' } },
  ] } }] }));
  const model = createNovitaProvider({ apiKey: 'test', fetch: fetchMock }).imageModel(id);
  const run = (input: Record<string, string | boolean | string[]>) => model.doGenerate!({
    ...options, providerOptions: { novita: { input } },
  });
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  await run({ background: 'transparent', googleSearch: true, thinkingLevel: 'minimal', mask: [png], urls: [png] });
  expect(fetchMock.mock.calls[0][0]).toContain('/v1beta/');
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({
    tools: [{ googleSearch: {} }],
    contents: [{ parts: [{ text: options.prompt }, { inlineData: { mimeType: 'image/png' } }] }],
    generationConfig: { responseModalities: ['IMAGE'], thinkingConfig: { thinkingLevel: 'MINIMAL' },
      imageConfig: { background: 'TRANSPARENT' }, responseFormat: { image: { mimeType: 'IMAGE_PNG' } } },
  });
  await run({ outputFormat: 'jpeg', background: 'opaque', thinkingLevel: 'medium' });
  expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).generationConfig).toMatchObject({
    responseFormat: { image: { mimeType: 'IMAGE_JPEG' } }, imageConfig: { background: 'OPAQUE' },
  });
  await expect(run({ background: 'transparent', outputFormat: 'jpeg' })).rejects.toThrow('PNG');
  await expect(run({ layerDecomposition: true, urls: [png, png] })).rejects.toThrow('图层');
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('requests aligned PNG layers and returns each image in order', async () => {
  const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ candidates: [{ content: {
    parts: ['AQ==', 'Ag==', 'Aw=='].map(data => ({ inlineData: { mimeType: 'image/png', data } })),
  } }] }));
  const model = createNovitaProvider({ apiKey: 'test', fetch: fetchMock }).imageModel(id);
  const result = await model.doGenerate!({ ...options, providerOptions: { novita: { input: {
    urls: ['data:image/png;base64,AQID'], layerDecomposition: true,
  } } } });
  const request = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
  expect(request.contents[0].parts[0].text).toContain('full-canvas PNG layers');
  expect(request.generationConfig.thinkingConfig.thinkingLevel).toBe('HIGH');
  expect(request.generationConfig.responseFormat.image.mimeType).toBe('IMAGE_PNG');
  expect(result.images).toEqual([1, 2, 3].map(value => new Uint8Array([value])));
});
