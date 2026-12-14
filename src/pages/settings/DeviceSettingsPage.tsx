import ImageCacheSettings from './ImageCacheSettings';

/**
 * The device settings the hub's `Device` entry opens. Today the device keeps one
 * thing the person can read and control: the local image cache, whose panel is
 * unchanged from the page it used to share with the location card.
 */
export default function DeviceSettingsPage() {
  return (
    <div className="mx-auto max-w-lg space-y-8">
      <div>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground">Device settings</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          What this device keeps on hand to show your wardrobe again.
        </p>
      </div>

      <ImageCacheSettings />
    </div>
  );
}
