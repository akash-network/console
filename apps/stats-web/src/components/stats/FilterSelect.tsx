interface FilterSelectProps<T extends string> {
  label: string;
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
}

export function FilterSelect<T extends string>({ label, options, value, onChange }: FilterSelectProps<T>) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={event => onChange(event.target.value as T)}
      className="h-8 rounded-md border bg-card px-2.5 text-xs font-medium text-foreground outline-none focus:border-akash focus:ring-[3px] focus:ring-akash/20"
    >
      {options.map(option => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}
