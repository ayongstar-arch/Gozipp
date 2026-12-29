import type { Metadata, Viewport } from 'next';
import Navbar from '@/components/landing/Navbar';
import HeroSection from '@/components/landing/HeroSection';
import RoleSelectionSection from '@/components/landing/RoleSelectionSection';
import HowItWorksSection from '@/components/landing/HowItWorksSection';
import CoreFeaturesSection from '@/components/landing/CoreFeaturesSection';
import QueueSystemSection from '@/components/landing/QueueSystemSection';
import DriverBenefitsSection from '@/components/landing/DriverBenefitsSection';
import PassengerBenefitsSection from '@/components/landing/PassengerBenefitsSection';
import AppPreviewSection from '@/components/landing/AppPreviewSection';
import PricingSection from '@/components/landing/PricingSection';
import QrInviteSection from '@/components/landing/QrInviteSection';
import FaqSection from '@/components/landing/FaqSection';
import DownloadCtaSection from '@/components/landing/DownloadCtaSection';
import Footer from '@/components/landing/Footer';

const SITE_URL = (process.env.NEXT_PUBLIC_APP_URL || 'https://gozipp.app').replace(/\/$/, '');

export const metadata: Metadata = {
  alternates: { canonical: '/' },
};

// The landing page lets people zoom (the root layout locks zoom for the map/app screens).
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
  viewportFit: 'cover',
};

// Only facts visible on the page; no ratings/reviews markup.
const jsonLd = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'Organization',
      '@id': `${SITE_URL}/#organization`,
      name: 'GOZIPP',
      url: `${SITE_URL}/`,
      logo: `${SITE_URL}/icons/icon-512.png`,
    },
    {
      '@type': 'WebSite',
      '@id': `${SITE_URL}/#website`,
      name: 'GOZIPP',
      url: `${SITE_URL}/`,
      inLanguage: 'th',
      publisher: { '@id': `${SITE_URL}/#organization` },
    },
  ],
};

/**
 * A member on a device that knows them goes straight to the PIN screen, before this page is painted.
 * Coming here from inside the site (logo, back) or for a section (#faq) still shows the page.
 */
const memberRedirect = `(function(){try{
var l=location,s=localStorage;
if(s.getItem('gozipp_saved_phone')&&s.getItem('gozipp_has_pin')==='true'&&!l.hash&&document.referrer.indexOf(l.origin+'/')!==0){
var h=document.documentElement.style;h.visibility='hidden';setTimeout(function(){h.visibility=''},4000);
l.replace('/passenger'+l.search)}
}catch(e){}})()`;

export default function Home() {
  return (
    <main className="min-h-screen bg-[#04070B] flex flex-col font-kanit">
      <script dangerouslySetInnerHTML={{ __html: memberRedirect }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      <Navbar />
      <HeroSection />
      <RoleSelectionSection />
      <HowItWorksSection />
      <CoreFeaturesSection />
      <QueueSystemSection />
      <DriverBenefitsSection />
      <PassengerBenefitsSection />
      <AppPreviewSection />
      <PricingSection />
      <QrInviteSection />
      {/* TestimonialSection removed: its quotes were written in code, not from real users (audit F7). */}
      <FaqSection />
      <DownloadCtaSection />
      <Footer />
    </main>
  );
}
