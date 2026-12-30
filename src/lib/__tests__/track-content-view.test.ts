import { trackContentView } from '../track-content-view';

describe('trackContentView', () => {
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));

  it('counts an item once, and tries again after a failed answer', async () => {
    const fetchMock = jest.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true });
    global.fetch = fetchMock as unknown as typeof fetch;

    trackContentView('c1');
    trackContentView('c1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await flush();

    trackContentView('c1');
    await flush();
    trackContentView('c1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
