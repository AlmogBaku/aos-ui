/** The most rows a CSV preview lays out; Download carries the rest. */
export const MAX_ROWS = 500

/**
 * RFC 4180 rows: quoted fields may hold commas, line breaks, and doubled
 * quotes. Reading stops one row past `maxRows`, which marks it truncated.
 */
export function parseCsv(input: string, maxRows = MAX_ROWS) {
  const rows: string[][] = []
  let row: string[] = []
  let field = ""
  let quoted = false
  const finishRow = () => {
    row.push(field)
    rows.push(row)
    row = []
    field = ""
  }
  for (let index = 0; index < input.length && rows.length <= maxRows; index++) {
    const character = input[index]!
    if (quoted) {
      if (character !== '"') field += character
      else if (input[index + 1] === '"') {
        field += '"'
        index += 1
      } else quoted = false
    } else if (character === '"' && field.length === 0) quoted = true
    else if (character === ",") {
      row.push(field)
      field = ""
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && input[index + 1] === "\n") index += 1
      finishRow()
    } else field += character
  }
  if (rows.length <= maxRows && (field.length > 0 || row.length > 0))
    finishRow()
  return { rows: rows.slice(0, maxRows), truncated: rows.length > maxRows }
}

/**
 * A cell's address as a spreadsheet names it, by its row under the header,
 * from 0, or the header, and its column, from 0: the header's first cell is
 * A1.
 */
export function csvAddress(row: number | "header", column: number) {
  let name = ""
  for (let n = column + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name
  return `${name}${row === "header" ? 1 : row + 2}`
}
