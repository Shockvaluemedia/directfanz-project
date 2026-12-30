import { NextRequest } from 'next/server';
import { withApi } from '@/lib/api-auth';
import { listMyPlaces } from '@/lib/companies';
import { companyResponse } from '../respond';

// GET /api/companies/mine - the companies the signed-in person belongs to
export async function GET(request: NextRequest) {
  return withApi(request, req =>
    companyResponse(() => listMyPlaces(req.user.id), 'Failed to load your companies')
  );
}
