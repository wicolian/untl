import { cn } from "@/lib/utils";

/** A real Studio screenshot in a plain frame, with a caption that says what it shows. */
export function Shot({
  src,
  darkSrc,
  alt,
  caption,
  width = 1440,
  height = 900,
  className,
  priority = false,
}: {
  src: string;
  darkSrc?: string;
  alt: string;
  caption?: string;
  width?: number;
  height?: number;
  className?: string;
  priority?: boolean;
}) {
  return (
    <figure className={cn("m-0", className)}>
      <div className="overflow-hidden rounded-[14px] border border-line-strong bg-panel shadow-lift">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          alt={alt}
          width={width}
          height={height}
          loading="eager"
          fetchPriority={priority ? "high" : "auto"}
          decoding="async"
          className={cn("block h-auto w-full", darkSrc && "dark:hidden")}
        />
        {darkSrc ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={darkSrc} alt={alt} width={width} height={height} loading="eager" decoding="async" className="hidden h-auto w-full dark:block" />
        ) : null}
      </div>
      {caption ? <figcaption className="mt-3 text-[13px] leading-5 text-quiet">{caption}</figcaption> : null}
    </figure>
  );
}
