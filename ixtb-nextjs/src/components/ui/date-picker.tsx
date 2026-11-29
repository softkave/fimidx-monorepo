"use client";

import { format } from "date-fns";
import { Calendar as CalendarIcon } from "lucide-react";

import { Button } from "@/src/components/ui/button";
import { Calendar } from "@/src/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/src/components/ui/popover";
import { cn } from "@/src/lib/utils";
import { useCallback, useMemo } from "react";
import { Input } from "@/src/components/ui/input";

export interface IDatePickerProps {
  date?: string | Date | null;
  setDate: (date: string | undefined) => void;
  className?: string;
}

export function DatePicker(props: IDatePickerProps) {
  const { date, setDate, className } = props;
  const dateValue = useMemo(() => {
    if (typeof date === "string") {
      return new Date(date);
    }

    return date;
  }, [date]);

  const handleSelect = useCallback(
    (date: Date | undefined) => {
      if (date) {
        setDate(date.toISOString());
      } else {
        setDate(undefined);
      }
    },
    [setDate]
  );

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant={"outline"}
            className={cn(
              "w-[280px] justify-start text-left font-normal",
              className,
              !date && "text-muted-foreground"
            )}
          >
            <CalendarIcon className="mr-2 h-4 w-4" />
            {date ? format(date, "PPP") : <span>Pick a date</span>}
          </Button>
        }
      />
      <PopoverContent className="w-auto p-0">
        <Calendar
          mode="single"
          selected={dateValue ?? undefined}
          onSelect={handleSelect}
        />
      </PopoverContent>
    </Popover>
  );
}

export interface IDateTimePickerProps {
  value?: string | null;
  onChange: (value: string) => void;
  className?: string;
}

function toLocalDateTimeValue(date: Date) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function DateTimePicker({ value, onChange, className }: IDateTimePickerProps) {
  const selectedDate = useMemo(() => {
    if (!value) return undefined;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? undefined : date;
  }, [value]);

  const handleDateSelect = useCallback(
    (date: Date | undefined) => {
      if (!date) return;

      const nextDate = new Date(date);
      if (selectedDate) {
        nextDate.setHours(
          selectedDate.getHours(),
          selectedDate.getMinutes(),
          0,
          0
        );
      } else {
        nextDate.setHours(0, 0, 0, 0);
      }
      onChange(toLocalDateTimeValue(nextDate));
    },
    [onChange, selectedDate]
  );

  const handleTimeChange = useCallback(
    (time: string) => {
      if (!time) return;

      const [hours, minutes] = time.split(":").map(Number);
      const nextDate = selectedDate ? new Date(selectedDate) : new Date();
      nextDate.setHours(hours, minutes, 0, 0);
      onChange(toLocalDateTimeValue(nextDate));
    },
    [onChange, selectedDate]
  );

  return (
    <div className={cn("flex flex-col gap-2 sm:flex-row", className)}>
      <Popover>
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="outline"
              className={cn(
                "w-full justify-start text-left font-normal",
                !selectedDate && "text-muted-foreground"
              )}
            >
              <CalendarIcon className="mr-2 h-4 w-4" />
              {selectedDate ? format(selectedDate, "PPP") : <span>Pick a date</span>}
            </Button>
          }
        />
        <PopoverContent className="w-auto p-0">
          <Calendar
            mode="single"
            selected={selectedDate}
            onSelect={handleDateSelect}
          />
        </PopoverContent>
      </Popover>
      <Input
        type="time"
        value={selectedDate ? format(selectedDate, "HH:mm") : ""}
        onChange={(event) => handleTimeChange(event.target.value)}
        aria-label="Run time"
        className="sm:w-36"
      />
    </div>
  );
}
