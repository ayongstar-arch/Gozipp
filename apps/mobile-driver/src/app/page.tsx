'use client';

import React from 'react';
import DriverApp from '@/components/DriverApp';

export default function Home() {
  return (
    <div className="gz-app gz-screen overflow-y-auto overflow-x-hidden bg-slate-950">
      <DriverApp driverData={undefined} matchedRider={undefined} />
    </div>
  );
}

