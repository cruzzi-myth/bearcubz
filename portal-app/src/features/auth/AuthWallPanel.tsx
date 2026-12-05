import type { ReactNode } from 'react';
import './auth-wall.css';

export type WallTone = 'working' | 'pending' | 'blocked' | 'error';

/**
 * One consistent panel for every state of the security wall: progress, access pending, access revoked and connection
 * problems. Authentication problems ("we could not confirm who you are") and authorization problems ("we know who you
 * are and this account has no workspace") are deliberately different titles with different actions.
 */
export function AuthWallPanel({
  tone,
  title,
  children,
  actions,
  testId,
}: {
  tone: WallTone;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  testId: string;
}) {
  return (
    <div className="sp-wall" data-testid={testId} data-tone={tone}>
      <div className="sp-wall__panel" role={tone === 'working' ? 'status' : 'alert'} aria-live={tone === 'working' ? 'polite' : 'assertive'}>
        {tone === 'working' && <span className="sp-wall__pulse" aria-hidden="true" />}
        <h1 className="sp-wall__title">{title}</h1>
        {children && <p className="sp-wall__text">{children}</p>}
        {actions && <div className="sp-wall__actions">{actions}</div>}
      </div>
    </div>
  );
}
