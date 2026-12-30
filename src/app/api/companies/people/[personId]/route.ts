import { NextRequest } from 'next/server';
import { withApi } from '@/lib/api-auth';
import { removePerson } from '@/lib/companies';
import { companyResponse } from '../../respond';

type Params = { params: Promise<{ personId: string }> };

// DELETE /api/companies/people/:personId - cancel an invite, remove someone, or leave
export async function DELETE(request: NextRequest, { params }: Params) {
  const { personId } = await params;
  return withApi(request, req =>
    companyResponse(async () => {
      await removePerson(req.user.id, personId);
      return null;
    }, 'Failed to remove that person')
  );
}
