import { describe, it, expect } from 'vitest';
import { isDistractionSite, normaliseSite } from '../distraction-gate.js';

describe('normaliseSite', () => {
  it('reduces a pasted address to its host', () => {
    expect(normaliseSite(' HTTPS://www.Reddit.com:443/r/all?sort=top ')).toBe('reddit.com');
  });
});

describe('isDistractionSite', () => {
  const sites = ['reddit.com'];

  it('covers the site and its subdomains', () => {
    expect(isDistractionSite('www.reddit.com', sites)).toBe(true);
    expect(isDistractionSite('old.reddit.com', sites)).toBe(true);
  });

  it('does not cover a host that only ends in the same letters', () => {
    expect(isDistractionSite('notreddit.com', sites)).toBe(false);
  });
});
