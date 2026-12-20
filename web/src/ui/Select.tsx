import {
  Children,
  isValidElement,
  useCallback,
  useState,
  type AriaAttributes,
  type ReactNode,
} from "react";
import { Check, ChevronDown } from "lucide-react";
import { Select as Choice } from "radix-ui";
import "./select.css";

type Props = AriaAttributes & {
  id?: string;
  name?: string;
  className?: string;
  value?: string | number;
  disabled?: boolean;
  onValueChange?: (value: string) => void;
  children: ReactNode;
};

type Option = {
  value?: string | number;
  disabled?: boolean;
  children: ReactNode;
};

// Keep option declarations next to their data. Radix handles focus, keyboard
// navigation and typeahead. Prefix values because "" is a real choice here.
export function Select({
  children,
  name,
  value,
  disabled,
  className,
  onValueChange,
  ...aria
}: Props) {
  const [local, setLocal] = useState("");
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  // Native modal dialogs make portals mounted outside them inert.
  const attach = useCallback((node: HTMLButtonElement | null) => {
    if (node) setDialog(node.closest("dialog"));
  }, []);
  const current = String(value ?? local);
  const options = Children.toArray(children).flatMap((option) => {
    if (!isValidElement<Option>(option)) return [];
    const { children: label, value, disabled } = option.props;
    return [{ label, value: String(value ?? label), disabled }];
  });
  const selected =
    options.find((item) => item.value === current) ??
    (value == null ? options[0] : undefined);

  return (
    <>
      {name && (
        <input
          type="hidden"
          name={name}
          disabled={disabled}
          value={selected?.value ?? ""}
        />
      )}
      <Choice.Root
        disabled={disabled || !options.length}
        value={selected ? ":" + selected.value : ""}
        onValueChange={(key) => {
          const next = key.slice(1);
          if (value === undefined) setLocal(next);
          onValueChange?.(next);
        }}
      >
        <Choice.Trigger
          {...aria}
          className={"u-select " + (className ?? "")}
          ref={attach}
        >
          <Choice.Value
            placeholder={options.length ? "Choose an option" : "No options"}
          />
          <Choice.Icon asChild>
            <ChevronDown size={15} />
          </Choice.Icon>
        </Choice.Trigger>
        <Choice.Portal container={dialog}>
          <Choice.Content
            className="u-options"
            position="popper"
            align="start"
            sideOffset={5}
            collisionPadding={8}
          >
            <Choice.Viewport>
              {options.map(({ label, value, disabled }) => (
                <Choice.Item
                  key={value}
                  value={":" + value}
                  disabled={disabled}
                  className="u-option"
                >
                  <Choice.ItemText>{label}</Choice.ItemText>
                  <Choice.ItemIndicator>
                    <Check size={15} />
                  </Choice.ItemIndicator>
                </Choice.Item>
              ))}
            </Choice.Viewport>
          </Choice.Content>
        </Choice.Portal>
      </Choice.Root>
    </>
  );
}
