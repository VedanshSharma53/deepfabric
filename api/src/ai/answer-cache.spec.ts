import { AnswerCache } from './answer-cache';

describe('AnswerCache', () => {
  it('returns the stored answer for exactly the same input', () => {
    const c = new AnswerCache();
    const key = AnswerCache.key('v2', 'model', 'note', { orders: [1] });
    c.set(key, { actions: [] });
    expect(
      c.get(AnswerCache.key('v2', 'model', 'note', { orders: [1] })),
    ).toEqual({ actions: [] });
  });

  it('any change in the input (data, note, prompt version) is a miss', () => {
    const c = new AnswerCache();
    c.set(AnswerCache.key('v2', 'm', 'note', { orders: [1] }), 1);
    expect(
      c.get(AnswerCache.key('v2', 'm', 'note', { orders: [2] })),
    ).toBeUndefined();
    expect(
      c.get(AnswerCache.key('v3', 'm', 'note', { orders: [1] })),
    ).toBeUndefined();
  });

  it('forgets after its time to live, and drops the oldest when full', () => {
    const expired = new AnswerCache(10, -1);
    expired.set('k', 1);
    expect(expired.get('k')).toBeUndefined();
    const small = new AnswerCache(2);
    small.set('a', 1);
    small.set('b', 2);
    small.set('c', 3);
    expect(small.get('a')).toBeUndefined();
    expect(small.get('c')).toBe(3);
  });
});
