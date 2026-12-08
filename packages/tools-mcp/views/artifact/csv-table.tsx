import { useMemo, type CSSProperties } from "react"

import { csvCell, MAX_ROWS, parseCsv } from "./csv"
import { Reviewed } from "./review/reviewed"

/**
 * Rows of text as a table in a box of its own that scrolls, under a sticky
 * row naming the columns. With `rowHeaders`, each row leads with its own name,
 * which stays in view as the table scrolls sideways. `note` follows the table.
 * `address` names each cell of the file, by its row (or the header) and
 * column, for the review layer; a header cell it names no address for, and
 * each row's own name, only name the cells, so the layer skips them.
 */
export function DataTable({
  header,
  rows,
  rowHeaders,
  address,
  label,
  note,
  style,
}: {
  header: readonly string[] | undefined
  rows: readonly (readonly string[])[]
  rowHeaders?: readonly string[]
  address?: (row: number | "header", column: number) => string | undefined
  label: string
  note?: string | undefined
  style: CSSProperties
}) {
  const named = (row: number | "header", column: number) => {
    const at = address?.(row, column)
    return at === undefined ? { "data-review-skip": "" } : { "data-cell": at }
  }
  return (
    <div
      tabIndex={0}
      role="region"
      aria-label={label}
      style={style}
      className="overflow-auto rounded-md border outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <table className="w-full border-collapse text-xs tabular-nums">
        {header ? (
          <thead className="sticky top-0 z-10 bg-muted">
            <tr>
              {rowHeaders ? (
                <td className="sticky start-0 border-b bg-muted" />
              ) : null}
              {header.map((cell, index) => (
                <th
                  key={index}
                  scope="col"
                  dir="auto"
                  {...named("header", index)}
                  className="border-b px-3 py-2 text-start font-medium"
                >
                  {cell}
                </th>
              ))}
            </tr>
          </thead>
        ) : null}
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex} className="border-b last:border-b-0">
              {rowHeaders ? (
                <th
                  scope="row"
                  data-review-skip=""
                  className="sticky start-0 bg-muted px-3 py-2 text-end font-medium text-muted-foreground"
                >
                  {rowHeaders[rowIndex]}
                </th>
              ) : null}
              {row.map((cell, cellIndex) => (
                <td
                  key={cellIndex}
                  dir="auto"
                  {...named(rowIndex, cellIndex)}
                  className="px-3 py-2 text-start align-top whitespace-pre-wrap"
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {note ? (
        <p className="m-0 border-t p-3 text-xs text-muted-foreground">{note}</p>
      ) : null}
    </div>
  )
}

/** A CSV table's cell's address: the rows under the header follow it. */
const csvAddress = (row: number | "header", column: number) =>
  csvCell(row === "header" ? 0 : row + 1, column)

/**
 * A CSV file as a table whose first row names the columns, and in the side
 * panel and full screen the review surface, whose cells take an edit.
 */
export function CsvTable({
  text,
  label,
  truncatedLabel,
  style,
}: {
  text: string
  label: string
  truncatedLabel: (rows: number) => string
  style: CSSProperties
}) {
  const { height } = style
  // One table per version, which React never reconciles under the edits the
  // layer lays over its cells.
  const table = useMemo(() => {
    const { rows, truncated } = parseCsv(text)
    const [header, ...body] = rows
    return (
      <DataTable
        header={header}
        rows={body}
        address={csvAddress}
        label={label}
        note={truncated ? truncatedLabel(MAX_ROWS) : undefined}
        style={{ height }}
      />
    )
  }, [text, label, truncatedLabel, height])
  return <Reviewed>{table}</Reviewed>
}
