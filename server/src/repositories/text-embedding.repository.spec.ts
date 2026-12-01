import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { TextEmbeddingRepository } from 'src/repositories/text-embedding.repository.js';

describe(TextEmbeddingRepository.name, () => {
  let sut: TextEmbeddingRepository;
  let logger: LoggingRepository;
  const fetchMock = vi.fn<typeof fetch>();
  const url = 'http://tei:80';

  beforeEach(() => {
    logger = LoggingRepository.create();
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    sut = new TextEmbeddingRepository(logger);
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('posts normalized truncated text and serializes the first vector', async () => {
    fetchMock.mockResolvedValue(Response.json([[0.1, -0.2, 0.3]]));
    await expect(sut.embed(url, 'page text')).resolves.toBe('[0.1,-0.2,0.3]');
    expect(fetchMock).toHaveBeenCalledWith(`${url}/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inputs: 'page text', truncate: true, normalize: true }),
    });
  });

  // fork: meaning highlight
  it('embeds several texts in one request, one vector each', async () => {
    fetchMock.mockResolvedValue(
      Response.json([
        [1, 0],
        [0, 1],
      ]),
    );
    await expect(sut.embedMany(url, ['a', 'b'])).resolves.toEqual([
      [1, 0],
      [0, 1],
    ]);
    expect(fetchMock).toHaveBeenCalledWith(`${url}/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inputs: ['a', 'b'], truncate: true, normalize: true }),
    });
  });

  it('makes no request for no texts and rejects a response of the wrong length', async () => {
    await expect(sut.embedMany(url, [])).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValue(Response.json([[1, 0]]));
    await expect(sut.embedMany(url, ['a', 'b'])).rejects.toThrow('one nonempty numeric vector per input');
  });

  it('rejects a response whose vectors differ in length', async () => {
    fetchMock.mockResolvedValue(
      Response.json([
        [1, 0],
        [0, 1, 0],
      ]),
    );
    await expect(sut.embedMany(url, ['a', 'b'])).rejects.toThrow('vectors of the same length');
  });

  it('discovers the model id and probes the vector dimension', async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ model_id: 'my-model' }))
      .mockResolvedValueOnce(Response.json([[1, 2, 3]]));
    await expect(sut.getInfo(`${url}/`)).resolves.toEqual({ modelId: 'my-model', dimension: 3 });
    expect(fetchMock).toHaveBeenNthCalledWith(1, `${url}/info`, undefined);
    expect(fetchMock).toHaveBeenNthCalledWith(2, `${url}/embed`, expect.any(Object));
  });

  it.each([{ response: [] }, { response: [[]] }, { response: [[1, 'invalid']] }])(
    'rejects malformed vectors $response',
    async ({ response }) => {
      fetchMock.mockResolvedValue(Response.json(response));
      await expect(sut.embed(url, 'text')).rejects.toThrow('nonempty numeric vector');
    },
  );

  it('rejects unsuccessful responses with a warning', async () => {
    fetchMock.mockResolvedValue(new Response('unavailable', { status: 503 }));
    await expect(sut.embed(url, 'text')).rejects.toThrow('failed for URL');
    expect(logger.warn).toHaveBeenCalled();
  });

  it('wraps network failures', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    await expect(sut.getInfo(url)).rejects.toThrow('failed for URL');
    expect(logger.warn).toHaveBeenCalled();
  });

  it('returns health from status without reading a JSON body', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockRejectedValueOnce(new Error('offline'));
    await expect(sut.isHealthy(url)).resolves.toBe(true);
    await expect(sut.isHealthy(url)).resolves.toBe(false);
    await expect(sut.isHealthy(url)).resolves.toBe(false);
  });
});
