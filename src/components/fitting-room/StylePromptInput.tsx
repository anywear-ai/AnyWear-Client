import { Input } from '@/components/ui/input';
interface StylePromptInputProps {
  value: string;
  onChange: (val: string) => void;
}

const MAX_LENGTH = 500;

export default function StylePromptInput({ value, onChange }: StylePromptInputProps) {
  return (
    <div>
      <label htmlFor="fitting-room-style-prompt" className="sr-only">Describe optional style preferences</label>
      <Input
        id="fitting-room-style-prompt"
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        maxLength={MAX_LENGTH}
        placeholder="e.g., Studio lighting, white background, editorial style"
        className="w-full border border-border rounded-md px-3 py-2 text-foreground placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-ring focus:border-primary"
      />
      <p id="fitting-room-style-prompt-count" className="mt-1 text-right text-xs text-muted-foreground">{value.length}/{MAX_LENGTH}</p>
    </div>
  );
}
