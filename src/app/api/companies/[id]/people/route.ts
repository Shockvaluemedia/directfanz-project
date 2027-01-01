import { NextRequest } from 'next/server';
import { withApi } from '@/lib/api-auth';
import { invitePerson, invitePersonSchema } from '@/lib/companies';
import { companyResponse } from '../../respond';

type Params = { params: Promise<{ id: string }> };

// POST /api/companies/:id/people { email, role } - make a single-use invite.
// The code is in this response only; it can't be read back later.
export async function POST(request: NextRequest, { params }: Params) {
  const { id } = await params;
  return withApi(request, req =>
    companyResponse(
      async () => invitePerson(req.user.id, id, invitePersonSchema.parse(await request.json())),
      'Failed to create the invite'
    )
  );
}
