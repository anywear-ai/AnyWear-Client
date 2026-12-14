import { useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';

import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { CLIENT_VERSION } from '../lib/client-version';
import { isAndroidApp } from '../lib/platform';
import { useClientVersionRefusalStore } from '../store/clientVersionRefusalStore';

/**
 * The one published address a refused Android or desktop build can use. It is
 * the Releases page, never `releases/latest` or a tag deep-link: while every
 * published release is a prerelease, `/latest` names no build, and a tag stales
 * on the next release. The page answers 200 and carries the newest `client-v*`
 * APK, which is the only distribution channel the Android app has.
 */
export const CLIENT_RELEASES_URL = 'https://github.com/anywear-ai/AnyWear-Client/releases';

type CopyHint = 'idle' | 'copied' | 'manual';

/**
 * The blocking screen shown in place of the whole shell when the Service refuses
 * this build.
 *
 * It is terminal for the document: it offers exactly one platform-appropriate
 * way to a newer build and no way to dismiss the state. Nothing here offers a
 * retry, a wait or a pending state, because none of them can change the build.
 * The blocking layer is a layout-only fixed region; the message is official
 * Card and Field composition.
 */
export default function UpdateRequiredScreen() {
  const refusal = useClientVersionRefusalStore((state) => state.refusal);
  const addressField = useRef<HTMLInputElement>(null);
  const [copyHint, setCopyHint] = useState<CopyHint>('idle');

  if (!refusal) return null;

  // `??` and never `||`: a reported `0` is a legitimate version.
  const buildVersion = refusal.receivedClientVersion ?? CLIENT_VERSION;
  const requiredVersion = refusal.minimumClientVersion;

  const inTauri = isTauri();
  const androidApp = inTauri && isAndroidApp();
  const desktopApp = inTauri && !androidApp;

  /** The platform's own selection is the copy route when the Clipboard API cannot run. */
  const selectAddress = () => {
    const field = addressField.current;
    setCopyHint('manual');
    if (!field) return;
    field.focus();
    field.select();
  };

  const copyAddress = () => {
    const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
    if (!clipboard?.writeText) {
      selectAddress();
      return;
    }
    clipboard.writeText(CLIENT_RELEASES_URL).then(
      () => setCopyHint('copied'),
      () => selectAddress(),
    );
  };

  const copyInstruction = copyHint === 'copied'
    ? 'Address copied.'
    : copyHint === 'manual'
      ? 'The address is selected. Copy it with your device and open the newest release.'
      : androidApp
        ? 'Touch and hold the address to copy it, then install the newest release.'
        : 'Select the address to copy it, then open the newest release in a browser.';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="w-full max-w-lg" role="alert">
        <Card>
          <CardHeader>
            <CardTitle>
              <h1>Update required</h1>
            </CardTitle>
            <CardDescription>
              {requiredVersion === null
                ? 'This app requires a newer version than the one you have, and the Service did not say which.'
                : `This app requires version ${requiredVersion}.`}
            </CardDescription>
            <CardDescription>{`This build is version ${buildVersion}.`}</CardDescription>
            {refusal.detailsReported && refusal.receivedClientVersion === null ? (
              <CardDescription>
                The Service did not receive a usable version from this build.
              </CardDescription>
            ) : null}
          </CardHeader>

          {!inTauri ? (
            <CardFooter>
              <Button
                type="button"
                onClick={() => window.location.reload()}
              >
                Reload
              </Button>
            </CardFooter>
          ) : (
            <CardContent>
              {desktopApp ? (
                <p className="text-sm text-muted-foreground">
                  No desktop build is published for this platform.
                </p>
              ) : null}
              <Field>
                <FieldLabel htmlFor="client-version-releases">Releases page address</FieldLabel>
                <div className="flex items-center gap-2">
                  <Input
                    id="client-version-releases"
                    ref={addressField}
                    type="text"
                    readOnly
                    value={CLIENT_RELEASES_URL}
                  />
                  <Button
                    type="button"
                    onClick={copyAddress}
                  >
                    Copy
                  </Button>
                </div>
                <FieldDescription>{copyInstruction}</FieldDescription>
              </Field>
            </CardContent>
          )}
        </Card>
      </div>
    </div>
  );
}
