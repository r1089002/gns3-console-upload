const labels = {
  verified: 'Laatste opslag bevestigd door Configcache.',
  unverified: 'Laatste opslag onbevestigd. Deze Configcache-kopie blijft beschikbaar.',
  previous: 'Vorige Configcache-kopie. Een nieuwere opslagversie is gemeld.',
};

export function showCacheVerification(element, verification, visible) {
  const state = typeof verification === 'string' && Object.hasOwn(labels, verification)
    ? verification : 'unverified';
  element.dataset.verification = state;
  element.textContent = visible ? labels[state] : '';
  element.hidden = !visible;
}
