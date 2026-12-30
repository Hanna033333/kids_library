export const SITE_URL = 'https://checkjari.com';
export const DEFAULT_OG_IMAGE_PATH = '/og-image.png';
export const DEFAULT_OG_IMAGE_WIDTH = 1200;
export const DEFAULT_OG_IMAGE_HEIGHT = 630;
export const DEFAULT_OG_IMAGE_TYPE = 'image/png';
export const DEFAULT_OG_IMAGE_ALT = '책자리 - 우리 동네 도서관 그림책 3초 검색 · 맞춤 큐레이션';

export function createDefaultOgImage(alt: string = DEFAULT_OG_IMAGE_ALT) {
  return {
    url: DEFAULT_OG_IMAGE_PATH,
    width: DEFAULT_OG_IMAGE_WIDTH,
    height: DEFAULT_OG_IMAGE_HEIGHT,
    type: DEFAULT_OG_IMAGE_TYPE,
    alt,
  };
}
