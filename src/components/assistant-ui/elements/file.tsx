"use client"

import { memo, type FC } from "react"
import { cva, type VariantProps } from "class-variance-authority"
import {
  FileIcon,
  FileTextIcon,
  ImageIcon,
  MusicIcon,
  VideoIcon,
  BracesIcon,
  DownloadIcon,
} from "lucide-react"
import type { FileMessagePartComponent } from "@assistant-ui/react"
import { currentHost } from "@/host"
import { cn } from "@/lib/utils"

const fileVariants = cva(
  "aui-file-root inline-flex items-center gap-3 rounded-lg transition-colors",
  {
    variants: {
      variant: {
        outline: "border border-border hover:bg-muted/50",
        ghost: "hover:bg-muted/50",
        muted: "bg-muted/50 hover:bg-muted/70",
      },
      size: {
        sm: "px-2.5 py-1.5 text-xs",
        default: "px-3 py-2 text-sm",
        lg: "px-4 py-3 text-base",
      },
    },
    defaultVariants: {
      variant: "outline",
      size: "default",
    },
  }
)

function getMimeTypeIcon(mimeType: string): FC<{ className?: string }> {
  const type = mimeType.toLowerCase()
  if (type.startsWith("image/")) {
    return ImageIcon
  }
  if (type === "application/pdf") {
    return FileTextIcon
  }
  if (type === "application/json") {
    return BracesIcon
  }
  if (type.startsWith("text/")) {
    return FileTextIcon
  }
  if (type.startsWith("audio/")) {
    return MusicIcon
  }
  if (type.startsWith("video/")) {
    return VideoIcon
  }
  return FileIcon
}

export type FileDataKind = "data-uri" | "url" | "base64" | "id"

function getFileDataKind(
  data: string,
  sourceType?: "url" | "id"
): FileDataKind {
  if (sourceType === "url" && /^data:/i.test(data)) return "data-uri"
  if (sourceType) return sourceType
  if (/^data:/i.test(data)) return "data-uri"
  if (/^https?:\/\//i.test(data)) return "url"
  // Base64 has no colon, so any other scheme names bytes held elsewhere, like
  // an `hgw-attachment:` upload link, rather than carrying them.
  if (/^[a-z][a-z0-9+.-]*:/i.test(data)) return "id"
  return "base64"
}

function getBase64Size(base64: string): number {
  const commaIndex = base64.indexOf(",")
  const base64Data = commaIndex >= 0 ? base64.slice(commaIndex + 1) : base64
  const padding = (base64Data.match(/=/g) || []).length
  return Math.floor((base64Data.length * 3) / 4) - padding
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export type FileRootProps = React.ComponentProps<"div"> &
  VariantProps<typeof fileVariants>

function FileRoot({
  className,
  variant,
  size,
  children,
  ...props
}: FileRootProps) {
  return (
    <div
      data-slot="file-root"
      data-variant={variant}
      data-size={size}
      className={cn(fileVariants({ variant, size, className }))}
      {...props}
    >
      {children}
    </div>
  )
}

type FileIconDisplayProps = React.ComponentProps<"span"> & {
  mimeType?: string
}

function FileIconDisplay({
  mimeType,
  className,
  children,
  ...props
}: FileIconDisplayProps) {
  return (
    <span
      data-slot="file-icon"
      className={cn("shrink-0 text-muted-foreground", className)}
      {...props}
    >
      {children ?? <MimeTypeIcon mimeType={mimeType} />}
    </span>
  )
}

function MimeTypeIcon({ mimeType }: { mimeType?: string }) {
  const type = mimeType?.toLowerCase()

  if (type?.startsWith("image/")) return <ImageIcon className="size-5" />
  if (type === "application/pdf") return <FileTextIcon className="size-5" />
  if (type === "application/json") return <BracesIcon className="size-5" />
  if (type?.startsWith("text/")) return <FileTextIcon className="size-5" />
  if (type?.startsWith("audio/")) return <MusicIcon className="size-5" />
  if (type?.startsWith("video/")) return <VideoIcon className="size-5" />
  return <FileIcon className="size-5" />
}

function FileName({
  className,
  children,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="file-name"
      className={cn("min-w-0 flex-1 truncate font-medium", className)}
      {...props}
    >
      {children || "Unnamed file"}
    </span>
  )
}

type FileSizeProps = React.ComponentProps<"span"> & {
  bytes: number
}

function FileSize({ bytes, className, ...props }: FileSizeProps) {
  return (
    <span
      data-slot="file-size"
      className={cn("shrink-0 text-muted-foreground", className)}
      {...props}
    >
      {formatFileSize(bytes)}
    </span>
  )
}

type FileDownloadProps = Omit<React.ComponentProps<"a">, "href"> & {
  data: string
  mimeType: string
  filename?: string
  sourceType?: "url" | "id"
}

function FileDownload({
  data,
  mimeType,
  filename,
  sourceType,
  className,
  children,
  ...props
}: FileDownloadProps) {
  if (typeof data !== "string") return null
  const kind = getFileDataKind(data, sourceType)
  if (kind === "id") return null
  if (kind === "url" && !/^(https?:\/\/|blob:)/i.test(data)) return null
  const href = kind === "base64" ? `data:${mimeType};base64,${data}` : data
  const host = currentHost()
  const name = filename || "download"
  // In the app a download goes through the shell's save dialog: inline bytes
  // as they are, an address only on the stored deployment.
  const saveInApp =
    host.kind === "app"
      ? (event: React.MouseEvent<HTMLAnchorElement>) => {
          props.onClick?.(event)
          if (event.defaultPrevented) return
          event.preventDefault()
          const saved =
            kind === "url" && !/^blob:/i.test(data)
              ? host.saveDeploymentFile(data, name)
              : fetch(href)
                  .then((response) => response.blob())
                  .then((blob) => host.saveFile(blob, name))
          saved.catch(() => {})
        }
      : undefined

  return (
    <a
      data-slot="file-download"
      href={href}
      download={filename || "download"}
      {...(kind === "url" && { target: "_blank", rel: "noopener noreferrer" })}
      className={cn(
        "shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground",
        className
      )}
      {...props}
      {...(saveInApp && { onClick: saveInApp })}
    >
      {children || <DownloadIcon className="size-4" />}
    </a>
  )
}

const FileImpl: FileMessagePartComponent = ({
  filename,
  data,
  mimeType,
  sourceType,
}) => {
  const kind = getFileDataKind(data, sourceType)
  const showSize =
    typeof data === "string" && (kind === "base64" || kind === "data-uri")

  return (
    <FileRoot>
      <FileIconDisplay mimeType={mimeType} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <FileName>{filename}</FileName>
        {showSize && (
          <FileSize bytes={getBase64Size(data)} className="text-xs" />
        )}
      </div>
      <FileDownload
        data={data}
        mimeType={mimeType}
        {...(filename !== undefined && { filename })}
        {...(sourceType !== undefined && { sourceType })}
      />
    </FileRoot>
  )
}

const File = memo(FileImpl) as unknown as FileMessagePartComponent & {
  Root: typeof FileRoot
  Icon: typeof FileIconDisplay
  Name: typeof FileName
  Size: typeof FileSize
  Download: typeof FileDownload
}

File.displayName = "File"
File.Root = FileRoot
File.Icon = FileIconDisplay
File.Name = FileName
File.Size = FileSize
File.Download = FileDownload

export {
  File,
  FileRoot,
  FileIconDisplay,
  FileName,
  FileSize,
  FileDownload,
  fileVariants,
  getMimeTypeIcon,
  getFileDataKind,
  getBase64Size,
  formatFileSize,
}
