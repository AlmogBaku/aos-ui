import { useEffect, useMemo, useState } from "react"

import type { ViewLabels } from "../locale"
import { Status } from "../ui/status"
import { Tabs } from "../ui/tabs"
import type { ViewApp } from "../view"
import { DataTable } from "./csv-table"
import { cellBlock } from "./review/edits"
import { Reviewed } from "./review/reviewed"
import { useReviewContext } from "./review/use-review"
import type { Room } from "./room"
import { readSheets } from "./sheet-worker"
import type { Sheet, SheetLimits, Workbook } from "./sheet-workbook"

type Labels = ViewLabels["artifact"]

type Read =
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; workbook: Workbook }

/**
 * A cell's address as the grid shows it, by its row and column in `sheet`:
 * its column's letters, then its row's number.
 */
const sheetCell = (sheet: Sheet, row: number, column: number) =>
  `${sheet.columns[column]}${sheet.rows[row]!.number}`

/** One sheet as Excel lays it out: column letters across, row numbers down. */
function SheetGrid({
  sheet,
  label,
  labels,
  limits,
  height,
}: {
  sheet: Sheet
  label: string
  labels: Labels
  limits: SheetLimits
  height: number | string
}) {
  // A sheet whose cells all lie past the limits holds more than it shows.
  if (sheet.rows.length === 0)
    return (
      <Status>
        {sheet.truncated
          ? labels.sheetTruncated(limits.rows, limits.columns)
          : labels.sheetEmpty}
      </Status>
    )
  return (
    <DataTable
      header={sheet.columns}
      rows={sheet.rows.map(({ cells }) => cells)}
      rowHeaders={sheet.rows.map(({ number }) => String(number))}
      // The column letters and row numbers name no cell of their own.
      address={(row, column) =>
        row === "header" ? undefined : sheetCell(sheet, row, column)
      }
      label={label}
      note={
        sheet.truncated
          ? labels.sheetTruncated(limits.rows, limits.columns)
          : undefined
      }
      style={{ height }}
    />
  )
}

/**
 * A spreadsheet, read by the sheet worker up to `limits`, as a grid of the
 * sheet it was saved on; with more than one sheet, a row of tabs above it,
 * which scrolls sideways when the sheets outnumber its width, switches between
 * them. A workbook that cannot be read shows no preview. In the side panel
 * and full screen the grid is the review surface, whose cells take an edit:
 * it tells the layer which sheet shows, turns to another's item, and reports
 * every sheet's cells for each version.
 */
export function SheetPreview({
  blob,
  filename,
  read,
  labels,
  room,
  limits,
}: {
  blob: Blob
  filename: string
  read: ViewApp["readServerResource"]
  labels: Labels
  room: Room
  limits: SheetLimits
}) {
  const [state, setState] = useState<Read>({ status: "loading" })
  const [selected, setSelected] = useState<number>()
  const review = useReviewContext()
  const workbook = state.status === "ready" ? state.workbook : undefined
  const shownSheet = workbook?.sheets[selected ?? workbook.active]?.name
  const setShowing = review?.setShowing
  const setBlocks = review?.setBlocks
  useEffect(() => {
    if (!workbook || !setShowing) return
    setShowing({
      sheet: shownSheet,
      show: ({ sheet }) => {
        const at = workbook.sheets.findIndex(({ name }) => name === sheet)
        if (at >= 0) setSelected(at)
      },
    })
    return () => setShowing(undefined)
  }, [workbook, shownSheet, setShowing])
  useEffect(() => {
    if (workbook)
      setBlocks?.(
        blob,
        workbook.sheets.flatMap((sheet) =>
          sheet.rows.flatMap(({ cells }, row) =>
            cells.flatMap((value, column) =>
              value
                ? [cellBlock(value, sheetCell(sheet, row, column), sheet.name)]
                : []
            )
          )
        )
      )
  }, [blob, workbook, setBlocks])
  useEffect(() => {
    const controller = new AbortController()
    readSheets(read, blob, limits, controller.signal).then(
      (workbook) => setState({ status: "ready", workbook }),
      () => {
        if (!controller.signal.aborted) setState({ status: "failed" })
      }
    )
    return () => controller.abort()
  }, [blob, limits, read])

  const index = workbook ? (selected ?? workbook.active) : 0
  const sheet = workbook?.sheets[index]
  const one = workbook?.sheets.length === 1
  // One grid per sheet, which React never reconciles under the edits the
  // layer lays over its cells.
  const grid = useMemo(
    () =>
      sheet && (
        <SheetGrid
          key={index}
          sheet={sheet}
          label={one ? filename : `${filename}: ${sheet.name}`}
          labels={labels}
          limits={limits}
          height={one ? room.height : "100%"}
        />
      ),
    [sheet, index, one, filename, labels, limits, room.height]
  )

  if (state.status === "loading") return <Status>{labels.loading}</Status>
  if (state.status === "failed") return <Status>{labels.noPreview}</Status>
  if (!sheet) return <Status>{labels.sheetEmpty}</Status>
  if (one) return <Reviewed>{grid}</Reviewed>
  return (
    <div className="flex flex-col gap-2" style={{ height: room.height }}>
      <Tabs
        label={labels.sheets}
        tabs={state.workbook.sheets.map(({ name }, at) => ({
          name: String(at),
          label: name,
        }))}
        selected={String(index)}
        onSelect={(name) => setSelected(Number(name))}
        className="min-h-0 flex-1"
      >
        <Reviewed className="h-full">{grid}</Reviewed>
      </Tabs>
    </div>
  )
}
