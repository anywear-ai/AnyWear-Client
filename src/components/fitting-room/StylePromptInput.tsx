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
        className="placeholder:text-muted-foreground"
      />
      <p id="fitting-room-style-prompt-count" className="mt-1 text-right text-xs text-muted-foreground">{value.length}/{MAX_LENGTH}</p>
    </div>
  );
}
