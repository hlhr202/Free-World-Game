import { useMemo, useState } from 'react';
import { Check, ChevronsUpDown, X } from 'lucide-react';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '../components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover';
import { cn } from '../lib/utils';

export interface CatalogOption {
  value: string;
  label: string;
  description?: string | undefined;
  group?: string | undefined;
  keywords?: readonly string[] | undefined;
  badge?: string | undefined;
  disabled?: boolean | undefined;
}

function matchesOrderedCharacterSubsequence(fullText: string, query: string): boolean {
  let queryCharIndex = 0;
  for (
    let textIndex = 0;
    textIndex < fullText.length && queryCharIndex < query.length;
    textIndex += 1
  ) {
    if (fullText[textIndex] === query[queryCharIndex]) {
      queryCharIndex += 1;
    }
  }
  return queryCharIndex === query.length;
}

export function catalogCommandFilter(
  itemValue: string,
  search: string,
  keywords?: string[],
): number {
  const query = search.trim().toLowerCase();
  if (!query) {
    return 1;
  }
  const haystackParts = [itemValue, ...(keywords ?? [])]
    .filter(Boolean)
    .map((part) => part.toLowerCase());
  const fullText = haystackParts.join(' ');

  if (haystackParts.some((part) => part === query)) {
    return 1;
  }
  if (haystackParts.some((part) => part.endsWith(`/${query}`))) {
    return 0.96;
  }
  if (haystackParts.some((part) => part.startsWith(query))) {
    return 0.92;
  }
  const tokens = query.split(/\s+/).filter(Boolean);
  if (tokens.length > 0 && tokens.every((tok) => fullText.includes(tok))) {
    return 0.8;
  }

  return matchesOrderedCharacterSubsequence(fullText, query) ? 0.35 : 0;
}

export interface CatalogComboboxProps {
  value: string | null | undefined;
  onChange?: ((nextValue: string) => void) | undefined;
  onValueChange?: ((nextValue: string) => void) | undefined;
  options: readonly CatalogOption[];
  placeholder?: string | undefined;
  searchPlaceholder?: string | undefined;
  emptyText?: string | undefined;
  allowClear?: boolean | undefined;
  clearValue?: string | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
  popoverClassName?: string | undefined;
  ariaLabel?: string | undefined;
}

export function CatalogCombobox({
  value,
  onChange,
  onValueChange,
  options,
  placeholder = '请选择...',
  searchPlaceholder = '搜索中文名或 ID...',
  emptyText = '未找到匹配项',
  allowClear = false,
  clearValue = '',
  disabled = false,
  className,
  popoverClassName,
  ariaLabel,
}: CatalogComboboxProps) {
  const [open, setOpen] = useState(false);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value),
    [options, value],
  );

  const groupedOptions = useMemo(() => {
    const groups = new Map<string, CatalogOption[]>();
    for (const opt of options) {
      const key = opt.group ?? '';
      const bucket = groups.get(key);
      if (bucket) {
        bucket.push(opt);
      } else {
        groups.set(key, [opt]);
      }
    }
    return Array.from(groups.entries());
  }, [options]);

  const emitChange = (nextValue: string) => {
    onChange?.(nextValue);
    onValueChange?.(nextValue);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={(nextOpen) => setOpen(nextOpen)}>
      <div className={cn('relative flex w-full min-w-0 items-center', className)}>
        <PopoverTrigger
          disabled={disabled}
          aria-expanded={open}
          aria-label={ariaLabel ?? placeholder}
          className={cn(
            'flex h-7 w-full min-w-0 cursor-pointer items-center justify-between gap-1.5 rounded-md border border-input bg-neutral-900/90 px-2.5 text-xs text-foreground shadow-xs transition-colors outline-none select-none hover:border-neutral-600 focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
            allowClear && value && 'pr-11',
          )}
        >
          <span className={cn('truncate', !selectedOption && !value && 'text-muted-foreground')}>
            {selectedOption ? selectedOption.label : value ? value : placeholder}
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground opacity-75" />
        </PopoverTrigger>
        {allowClear && value && !disabled && (
          <button
            type="button"
            aria-label="清空选择"
            title="清空选择"
            onClick={(event) => {
              event.stopPropagation();
              onChange?.(clearValue);
              onValueChange?.(clearValue);
            }}
            className="absolute right-6 inline-flex size-4 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        )}
      </div>

      <PopoverContent align="start" className={cn('w-68 p-0', popoverClassName)}>
        <Command filter={catalogCommandFilter}>
          <CommandInput placeholder={searchPlaceholder} />
          <CommandList>
            <CommandEmpty>{emptyText}</CommandEmpty>
            {groupedOptions.map(([groupName, items]) => (
              <CommandGroup
                key={groupName || '__ungrouped__'}
                heading={groupName || undefined}
                value={groupName || '__ungrouped__'}
              >
                {items.map((opt) => {
                  const isSelected = opt.value === value;
                  return (
                    <CommandItem
                      key={opt.value}
                      value={opt.value}
                      disabled={opt.disabled}
                      keywords={[
                        opt.label,
                        opt.value,
                        opt.description ?? '',
                        opt.group ?? '',
                        ...(opt.keywords ?? []),
                      ]}
                      onSelect={() => emitChange(opt.value)}
                      className="flex items-center justify-between gap-2"
                    >
                      <div className="flex min-w-0 flex-1 flex-col">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-medium text-foreground">{opt.label}</span>
                          {opt.badge && (
                            <span className="shrink-0 rounded bg-secondary px-1 py-0.2 text-[10px] text-muted-foreground">
                              {opt.badge}
                            </span>
                          )}
                        </div>
                        {(opt.description || opt.label !== opt.value) && (
                          <span className="truncate font-mono text-[10.5px] text-muted-foreground">
                            {opt.description ?? opt.value}
                          </span>
                        )}
                      </div>
                      <Check
                        className={cn(
                          'size-3.5 shrink-0 text-foreground transition-opacity',
                          isSelected ? 'opacity-100' : 'opacity-0',
                        )}
                      />
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
