import { Fragment, useEffect, type ReactNode } from 'react';
import { usePortalAuth } from '../../auth/PortalAuthContext';
import { bindStorageAccount } from '../lib/accountScope';

/** Points the workstation's browser storage at the signed-in account before anything inside can open it. */
export function AccountStorage({ children }: { children: ReactNode }) {
  const { session } = usePortalAuth();
  const userId = session?.user.id ?? null;
  const sameAccount = userId !== null && bindStorageAccount(userId);
  useEffect(() => {
    if (userId !== null && !sameAccount) window.location.reload();
  }, [userId, sameAccount]);
  return sameAccount ? <Fragment key={userId}>{children}</Fragment> : null;
}
