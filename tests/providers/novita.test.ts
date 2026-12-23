import { describe, expect, it, vi } from 'vitest';
import { createNovitaProvider } from '../../src/index.ts';

describe('createNovitaProvider protocols', () => {
  it('describes GPT Image 2.5 with its supported edit fields', async () => {
    const provider = createNovitaProvider({ apiKey: 'key', fetch: vi.fn() as typeof fetch });
    const description = await provider.describe(provider.imageModel('gpt-image-2.5-flare-oai'));
    expect(Object.keys(description.inputSchema?.properties ?? {})).toEqual(['urls', 'prompt', 'size', 'quality', 'moderation', 'output_format']);
    expect(description.defaultInput).toEqual({ urls: [], prompt: '', size: '1024x1024', quality: 'low', moderation: 'low', output_format: 'png' });
  });

  it('normalizes a synchronous Gemini image response', async () => {
    const fetchMock = vi.fn(async () => Response.json({ candidates: [{ content: { parts: [{ inline_data: { mime_type: 'image/png', data: 'BA==' } }] } }] }));
    const provider = createNovitaProvider({ apiKey: 'key', fetch: fetchMock as typeof fetch });
    const result = await provider.imageModel('gemini-3.1-flash-image').doGenerate!({ prompt: 'hello', n: 1, size: undefined, aspectRatio: undefined, seed: undefined, files: undefined, mask: undefined, providerOptions: {} });
    expect(result.images[0]).toEqual(new Uint8Array([4]));
  });

  it('materializes uploaded image URLs for the Gemini native request', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input) === 'https://files.test/reference.png') {
        return new Response(new Uint8Array([1, 2, 3]), {
          headers: { 'content-type': 'image/png' },
        });
      }
      const body = JSON.parse(String(init?.body));
      expect(body).toMatchObject({
        contents: [{ role: 'user', parts: [
          { text: 'edit this image' },
          { inlineData: { mimeType: 'image/png', data: 'AQID' } },
        ] }],
        generationConfig: { imageConfig: { aspectRatio: '1:1', imageSize: '2K' } },
      });
      return Response.json({
        candidates: [{ content: { parts: [{ inline_data: { mime_type: 'image/png', data: 'BA==' } }] } }],
      });
    });
    const provider = createNovitaProvider({ apiKey: 'key', fetch: fetchMock as typeof fetch });
    const result = await provider.imageModel('gemini-3-pro-image').doGenerate!({
      prompt: 'edit this image', n: 1, size: undefined, aspectRatio: undefined,
      seed: undefined, files: undefined, mask: undefined,
      providerOptions: { novita: { input: {
        prompt: 'edit this image', urls: ['https://files.test/reference.png'],
        aspectRatio: '1:1', imageSize: '2K',
      } } },
    });
    expect(result.images[0]).toEqual(new Uint8Array([4]));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('builds the Gemini wire contents from flat handler input', async () => {
    let requestBody: any;
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body));
      return Response.json({ candidates: [{ content: { parts: [{ inline_data: { mime_type: 'image/png', data: 'BA==' } }] } }] });
    });
    const provider = createNovitaProvider({ apiKey: 'key', fetch: fetchMock as typeof fetch });

    await provider.imageModel('gemini-3.1-flash-image').doGenerate!({
      prompt: 'flat prompt',
      n: 1,
      size: undefined,
      aspectRatio: undefined,
      seed: undefined,
      files: undefined,
      mask: undefined,
      providerOptions: {
        novita: {
          input: {
            urls: ['data:image/png;base64,AQID'],
            aspectRatio: '16:9',
            imageSize: '2K',
            includeTextResponse: false,
          },
        },
      },
    });

    expect(requestBody).toEqual({
      contents: [{
        role: 'user',
        parts: [
          { text: 'flat prompt' },
          { inlineData: { mimeType: 'image/png', data: 'AQID' } },
        ],
      }],
      generationConfig: {
        responseModalities: ['IMAGE'],
        imageConfig: { aspectRatio: '16:9', imageSize: '2K' },
      },
    });
  });

  it('supports Nano Banana 2.1 with the Gemini generateContent endpoint', async () => {
    let requestUrl = '';
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      requestUrl = String(input);
      return Response.json({ candidates: [{ content: { parts: [{ inline_data: { mime_type: 'image/png', data: 'BA==' } }] } }] });
    });
    const provider = createNovitaProvider({ apiKey: 'key', fetch: fetchMock as typeof fetch });
    const result = await provider.imageModel('gemini-nano-banana-2.1').doGenerate!({
      prompt: 'test image', n: 1, size: undefined, aspectRatio: undefined, seed: undefined,
      files: undefined, mask: undefined, providerOptions: {},
    });

    expect(requestUrl).toBe('https://api.novita.ai/gemini/v1/models/gemini-nano-banana-2.1:generateContent');
    expect(result.images[0]).toEqual(new Uint8Array([4]));
  });

  it('sends Seedream 5.5 text and reference-image requests through the ByteDance route and returns the image', async () => {
    const modelId = 'dola-seedream-5-5-261028';
    const imageUrl = 'https://images.example.test/seedream.png';
    const refUrl = 'https://images.example.test/reference.png';
    const inline = 'data:image/png;base64,AQID';
    const fetchMock = vi.fn<typeof fetch>(async (target) => String(target) === imageUrl
      ? new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } })
      : Response.json({ model: modelId, data: [{ url: imageUrl }] }));
    const provider = createNovitaProvider({ apiKey: 'test-key', fetch: fetchMock as typeof fetch });
    const model = provider.imageModel(modelId);
    const input = { prompt: 'image prompt', n: 1, size: undefined, aspectRatio: undefined, seed: undefined, files: undefined, mask: undefined, providerOptions: {} };

    const text = await model.doGenerate!(input);
    const edit = await model.doGenerate!({ ...input, providerOptions: { novita: { input: {
      image: [refUrl, inline], size: '2K', outputFormat: 'png', watermark: true,
    } } } });

    const requests = fetchMock.mock.calls.filter(([url]) => String(url) !== imageUrl);
    expect(requests.map(([url]) => url)).toEqual(Array(2).fill('https://api.novita.ai/v3/bytedance/api/v3/images/generations'));
    expect(new Headers(requests[0][1]?.headers).get('authorization')).toBe('Bearer test-key');
    expect(JSON.parse(String(requests[0][1]?.body))).toEqual({
      model: modelId, prompt: 'image prompt', size: '1K', response_format: 'url', output_format: 'jpeg', watermark: false,
    });
    expect(JSON.parse(String(requests[1][1]?.body))).toEqual({
      model: modelId, prompt: 'image prompt', size: '2K', image: [refUrl, inline], response_format: 'url', output_format: 'png', watermark: true,
    });
    expect(text.images).toEqual([new Uint8Array([1, 2, 3])]);
    expect(edit.images).toEqual(text.images);
    for (const [url, init] of fetchMock.mock.calls) {
      if (String(url) === imageUrl) expect(new Headers(init?.headers).has('authorization')).toBe(false);
    }
    await expect(model.doGenerate!({ ...input, providerOptions: { novita: { input: { size: '4K' } } } })).rejects.toThrow('size');
  });

  it('cancels a Seedance task through its persisted URL', async () => {
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => init?.method === 'DELETE' ? Response.json({}) : Response.json({ data: { id: 'novita-1' } }));
    const provider = createNovitaProvider({ apiKey: 'key', fetch: fetchMock as typeof fetch });
    const job = await provider.jobs.start({ model: provider.videoModel('doubao-seedance-2-0-260128'), input: { prompt: 'hello', n: 1, providerOptions: {} } });
    await job.cancel();
    expect((await job.status()).state).toBe('cancelled');
  });
});
