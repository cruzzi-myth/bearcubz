// Lazy-loaded as one chunk, so artists and visitors never download the workstation.
import { RequireSignalControl } from './auth/RequireSignalControl';
import { Workstation } from './ui/Workstation';
import { OutputPage } from './output/OutputPage';
import { AudioSenderPage } from './output/AudioSenderPage';
import { AccountStorage } from './auth/AccountStorage';

export function SignalControlWorkstationRoute() {
  return (
    <RequireSignalControl>
      <AccountStorage><Workstation /></AccountStorage>
    </RequireSignalControl>
  );
}

/** The page the OTHER computer opens to send a copy of audio over the local network (prototype). Same sign-in as the workstation. */
export function SignalControlAudioSenderRoute() {
  return (
    <RequireSignalControl>
      <AccountStorage><AudioSenderPage /></AccountStorage>
    </RequireSignalControl>
  );
}

/** The off-air rehearsal window: the same picture surface as the projector, fed by a separate channel, with a banner that says it is not on air. */
export function SignalControlRehearsalRoute() {
  return (
    <RequireSignalControl>
      <AccountStorage><OutputPage rehearsal /></AccountStorage>
    </RequireSignalControl>
  );
}

export function SignalControlOutputRoute() {
  return (
    <RequireSignalControl surface="projector">
      <AccountStorage><OutputPage /></AccountStorage>
    </RequireSignalControl>
  );
}
