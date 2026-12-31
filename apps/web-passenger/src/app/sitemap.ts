import type { MetadataRoute } from 'next';
import { LEGAL_APPROVED } from '@/components/legal/LegalPage';

const SITE_URL = (process.env.NEXT_PUBLIC_APP_URL || 'https://gozipp.app').replace(/\/$/, '');

/** Only canonical, indexable pages: the legal pages join once their text is approved. */
export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${SITE_URL}/`, changeFrequency: 'weekly', priority: 1 },
    ...(LEGAL_APPROVED ? ['privacy', 'terms'].map((page) => ({ url: `${SITE_URL}/${page}`, priority: 0.3 })) : []),
  ];
}
