import { NextRequest } from 'next/server';
import { companyResponse } from '@/app/api/companies/respond';
import { withAdminApi } from '@/lib/api-auth';
import { createCompany, createCompanySchema } from '@/lib/companies';

// POST /api/admin/companies { name, ownerEmail } - open a company and invite its owner
export async function POST(request: NextRequest) {
  return withAdminApi(request, req =>
    companyResponse(
      async () => createCompany(req.user.id, createCompanySchema.parse(await request.json())),
      'Failed to open the company'
    )
  );
}
