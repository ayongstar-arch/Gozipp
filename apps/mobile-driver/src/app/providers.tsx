'use client';

import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { startInstall } from '@/lib/install';
import { withSession } from '@/lib/session';

export default function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = React.useState(() => new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60 * 1000,
      },
    },
  }));

  React.useEffect(() => {
    if (typeof window !== 'undefined' && !(window as any).__fetch_intercepted) {
      (window as any).__fetch_intercepted = true;
      window.fetch = withSession(window.fetch.bind(window));
    }
  }, []);

  React.useEffect(() => startInstall(), []);

  return (
    <QueryClientProvider client={queryClient}>
      {children}
    </QueryClientProvider>
  );
}
