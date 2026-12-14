import { redirect } from 'next/navigation';

export default function WorkspaceHomeRedirectPage() {
  redirect('/app/conversations');
}
