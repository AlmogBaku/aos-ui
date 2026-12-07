/** The two locales a view renders in; the host reports a BCP 47 tag. */
export type ViewLocale = "en" | "he"

export function viewLocale(tag: string | undefined): ViewLocale {
  return tag?.toLowerCase().startsWith("he") ? "he" : "en"
}

/** The tag a view formats numbers and dates with. */
export const INTL_LOCALE: Record<ViewLocale, string> = {
  en: "en-US",
  he: "he-IL",
}

const enItems = (comments: number, edits: number) =>
  [
    comments ? (comments === 1 ? "1 comment" : `${comments} comments`) : "",
    edits ? (edits === 1 ? "1 edit" : `${edits} edits`) : "",
  ]
    .filter(Boolean)
    .join(" · ")
const enItemsAnd = (comments: number, edits: number) =>
  enItems(comments, edits).replace(" · ", " and ")
const heItems = (comments: number, edits: number) =>
  [
    comments ? (comments === 1 ? "הערה אחת" : `${comments} הערות`) : "",
    edits ? (edits === 1 ? "עריכה אחת" : `${edits} עריכות`) : "",
  ]
    .filter(Boolean)
    .join(" · ")
const heItemsAnd = (comments: number, edits: number) =>
  heItems(comments, edits).replace(" · ", " ו")

const REVIEW_EN = {
  layer: "Comments and edits",
  hint: "Select text to comment or edit",
  items: enItems,
  countLabel: (comments: number, edits: number) =>
    `${enItemsAnd(comments, edits)} on the file`,
  comment: "Comment",
  commentLabel: "Comment on the selected text",
  edit: "Edit",
  editLabel: "Edit the passage that holds the selection",
  placeholder: "Comment for the Agent",
  replyPlaceholder: "Reply to this thread",
  add: "Add comment",
  save: "Save",
  cancel: "Cancel",
  reply: "Reply",
  resolve: "Resolve",
  boxHint:
    "Goes to the Agent with your other comments and edits, as one message.",
  everyone: "Anyone who can open this file sees this comment.",
  editComment: "Edit comment",
  remove: "Remove comment",
  removeEdit: "Remove edit and restore the original text",
  removeReply: "Remove reply",
  dismiss: "Dismiss",
  sendAgain: "Send again",
  status: {
    waiting: "Waiting",
    notsent: "Not sent",
    sent: "Sent to the Agent",
    open: "Open",
    replied: "Replied",
    resolved: "Resolved",
    applied: "Applied",
    notapplied: "Not applied",
    changed: "Passage changed",
  },
  detail: {
    notsent: "The send was refused. It goes with the next Send.",
    notapplied:
      "The file does not have this change. It goes with the next Send.",
    applied: "The new version has this change.",
    changed:
      "This passage is not in the current version. The comment keeps its quote.",
    editChanged:
      "This passage is not in the current version. The edit keeps its text.",
  },
  group: { queued: "Queued", working: "Agent working", ended: "Turn ended" },
  groupDetail: {
    queued: "Waits behind the Agent's current turn.",
    working: "Its reply comes in the conversation.",
    ended: "No new version of the file. See the conversation.",
  },
  send: (count: number) => `Send (${count})`,
  sendLabel: (comments: number, edits: number) =>
    `Send ${enItemsAnd(comments, edits)}`,
  sendsIn: (seconds: number) =>
    `Sends in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`,
  cancelAuto: "Cancel auto-send",
  autoCancelled: "Auto-send cancelled",
  autoPaused: "Auto-send paused",
  notSent: (count: number) => `${count} not sent`,
  notApplied: (count: number) => `${count} not applied`,
  removed: "Comment removed.",
  editRemoved: "Edit removed. The original text is back.",
  undo: "Undo",
  dismissNotice: "Dismiss notice",
  toolong: "This passage is too long to edit here. Comment on it instead.",
  block:
    "Only one paragraph, heading, list item or table cell can be edited at a time.",
  drawn:
    "The page's own script draws this text, so it takes a comment, not an edit.",
  refused: "Not sent. The send was refused.",
  redrawn: "The page redrew this text",
  redrawnDetail:
    "The page shows its own words here again. Your edit still goes to the Agent.",
  newversion: "New version of the file.",
  unavailable: "Comments unavailable",
  restored: (count: number) =>
    count === 1 ? "Restored 1 waiting item" : `Restored ${count} waiting items`,
  card: (n: number, status: string) => `Comment ${n}, ${status}`,
  editCard: (n: number, status: string) => `Edit ${n}, ${status}`,
  marker: (labels: string) => labels,
  you: "You",
  operator: "Operator",
  guest: (tag: string) => `Guest · ${tag}`,
  agent: "Agent",
  otherSession: "Another Session",
  showResolved: "Show resolved",
  noResolved: "Nothing resolved yet.",
  review: "Review",
  reviewLabel: (count: number) =>
    count ? `Review, ${count} waiting` : "Review",
  slide: (n: number) => `Slide ${n}`,
  slideOf: (n: number, total: number) => `Slide ${n} of ${total}`,
  navPaused: "Slide keys paused",
  allSlides: "All slides",
  closeSlides: "Close all slides",
  onSlide: (count: number) => (count === 1 ? "1 item" : `${count} items`),
  keys: "Up and Down move by passage. Left and Right select a word; with Shift they extend the selection. Enter comments on the selection, or on the whole passage, and E edits it. Escape clears the selection.",
  fmt: {
    bar: "Formatting",
    b: "Bold",
    i: "Italic",
    c: "Inline code",
    href: "Link",
    removeLink: "Remove link",
    address: "Link address",
    apply: "Apply",
    httpsOnly: "Only https:// addresses can be linked.",
    done: "Done",
    doneLabel: "Done editing",
    cancelLabel: "Cancel edit",
  },
  a: {
    added: (n: number) => `Comment ${n} added. Waiting.`,
    editAdded: (n: number) => `Edit ${n} made. Waiting.`,
    editSaved: (n: number) => `Edit ${n} updated.`,
    sent: (comments: number, edits: number) =>
      `${enItemsAnd(comments, edits) || "Replies"} sent. The Agent is working.`,
    queued: (comments: number, edits: number) =>
      `${enItemsAnd(comments, edits) || "Replies"} queued until the Agent's turn ends.`,
    refused: "Not sent. The send was refused.",
    soon: "Sends in 10 seconds.",
    redrawn:
      "The page redrew text you edited. Your edit still goes to the Agent.",
  },
}

export type ReviewLabels = typeof REVIEW_EN

const REVIEW_HE: ReviewLabels = {
  layer: "הערות ועריכות",
  hint: "סמנו טקסט כדי להעיר או לערוך",
  items: heItems,
  countLabel: (comments, edits) => `${heItemsAnd(comments, edits)} על הקובץ`,
  comment: "הערה",
  commentLabel: "הוספת הערה על הטקסט שסומן",
  edit: "עריכה",
  editLabel: "עריכת הקטע שבו נמצא הטקסט שסומן",
  placeholder: "הערה לסוכן",
  replyPlaceholder: "תשובה בשרשור",
  add: "הוספת הערה",
  save: "שמירה",
  cancel: "ביטול",
  reply: "תשובה",
  resolve: "סגירת השרשור",
  boxHint: "תישלח לסוכן יחד עם שאר ההערות והעריכות, בהודעה אחת.",
  everyone: "כל מי שיכול לפתוח את הקובץ רואה את ההערה הזו.",
  editComment: "עריכת ההערה",
  remove: "הסרת ההערה",
  removeEdit: "הסרת העריכה והחזרת הטקסט המקורי",
  removeReply: "הסרת התשובה",
  dismiss: "סגירה",
  sendAgain: "שליחה חוזרת",
  status: {
    waiting: "ממתינה",
    notsent: "לא נשלחה",
    sent: "נשלחה לסוכן",
    open: "פתוחה",
    replied: "נענתה",
    resolved: "נסגרה",
    applied: "הוחלה",
    notapplied: "לא הוחלה",
    changed: "הקטע השתנה",
  },
  detail: {
    notsent: "השליחה נדחתה. היא תצא עם השליחה הבאה.",
    notapplied: "השינוי הזה לא מופיע בקובץ. הוא ייצא עם השליחה הבאה.",
    applied: "השינוי הזה מופיע בגרסה החדשה.",
    changed: "הקטע הזה לא מופיע בגרסה הנוכחית. ההערה שומרת את הציטוט.",
    editChanged: "הקטע הזה לא מופיע בגרסה הנוכחית. העריכה שומרת את הטקסט.",
  },
  group: { queued: "בתור", working: "הסוכן עובד", ended: "התור הסתיים" },
  groupDetail: {
    queued: "ממתינות אחרי התור הנוכחי של הסוכן.",
    working: "התשובה תגיע בשיחה.",
    ended: "אין גרסה חדשה של הקובץ. ראו בשיחה.",
  },
  send: (count) => `שליחה (${count})`,
  sendLabel: (comments, edits) => `שליחת ${heItemsAnd(comments, edits)}`,
  sendsIn: (seconds) =>
    `שליחה בעוד ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`,
  cancelAuto: "ביטול השליחה האוטומטית",
  autoCancelled: "השליחה האוטומטית בוטלה",
  autoPaused: "השליחה האוטומטית מושהית",
  notSent: (count) => `${count} לא נשלחו`,
  notApplied: (count) => `${count} לא הוחלו`,
  removed: "ההערה הוסרה.",
  editRemoved: "העריכה הוסרה. הטקסט המקורי חזר.",
  undo: "החזרה",
  dismissNotice: "סגירת ההודעה",
  toolong: "הקטע הזה ארוך מכדי לערוך אותו כאן. אפשר להעיר עליו במקום.",
  block: "אפשר לערוך רק פסקה, כותרת, פריט ברשימה או תא בטבלה אחד בכל פעם.",
  drawn:
    "הסקריפט של הדף מצייר את הטקסט הזה, ולכן אפשר להעיר עליו אבל לא לערוך אותו.",
  refused: "לא נשלח. השליחה נדחתה.",
  redrawn: "הדף צייר מחדש את הטקסט הזה",
  redrawnDetail: "הדף מציג כאן שוב את המילים שלו. העריכה שלך עדיין תגיע לסוכן.",
  newversion: "גרסה חדשה של הקובץ.",
  unavailable: "ההערות אינן זמינות",
  restored: (count) =>
    count === 1 ? "שוחזר פריט ממתין אחד" : `שוחזרו ${count} פריטים ממתינים`,
  card: (n, status) => `הערה ${n}, ${status}`,
  editCard: (n, status) => `עריכה ${n}, ${status}`,
  marker: (labels) => labels,
  you: "אני",
  operator: "מפעיל",
  guest: (tag) => `אורח · ${tag}`,
  agent: "הסוכן",
  otherSession: "שיחה אחרת",
  showResolved: "הצגת שרשורים סגורים",
  noResolved: "אין עדיין שרשורים סגורים.",
  review: "סקירה",
  reviewLabel: (count) => (count ? `סקירה, ${count} ממתינים` : "סקירה"),
  slide: (n) => `שקופית ${n}`,
  slideOf: (n, total) => `שקופית ${n} מתוך ${total}`,
  navPaused: "מקשי השקופיות מושהים",
  allSlides: "כל השקופיות",
  closeSlides: "סגירת כל השקופיות",
  onSlide: (count) => (count === 1 ? "פריט אחד" : `${count} פריטים`),
  keys: "למעלה ולמטה עוברים בין קטעים. ימינה ושמאלה בוחרים מילה, ועם Shift מרחיבים את הבחירה. Enter מוסיף הערה על הבחירה או על הקטע כולו, ו-E עורך אותו. Escape מנקה את הבחירה.",
  fmt: {
    bar: "עיצוב",
    b: "מודגש",
    i: "נטוי",
    c: "קוד בשורה",
    href: "קישור",
    removeLink: "הסרת הקישור",
    address: "כתובת הקישור",
    apply: "החלה",
    httpsOnly: "אפשר לקשר רק לכתובות https://‎.",
    done: "סיום",
    doneLabel: "סיום העריכה",
    cancelLabel: "ביטול העריכה",
  },
  a: {
    added: (n) => `הערה ${n} נוספה. ממתינה.`,
    editAdded: (n) => `עריכה ${n} נוספה. ממתינה.`,
    editSaved: (n) => `עריכה ${n} עודכנה.`,
    sent: (comments, edits) =>
      `${heItemsAnd(comments, edits) || "התשובות"} נשלחו. הסוכן עובד.`,
    queued: (comments, edits) =>
      `${heItemsAnd(comments, edits) || "התשובות"} בתור עד שהתור של הסוכן יסתיים.`,
    refused: "לא נשלח. השליחה נדחתה.",
    soon: "שליחה בעוד 10 שניות.",
    redrawn: "הדף צייר מחדש טקסט שערכת. העריכה שלך עדיין תגיע לסוכן.",
  },
}

export type ViewLabels = {
  waiting: string
  invalid: string
  cancelled: string
  chart: {
    showData: string
    hideData: string
    dataLabel: (title: string) => string
  }
  map: {
    loading: string
    fallbackTitle: string
    showLocations: string
    hideLocations: string
    locationsLabel: (title: string) => string
  }
  artifact: {
    refresh: string
    download: string
    open: string
    fullscreen: string
    pip: string
    more: string
    audio: string
    video: string
    playbackSpeed: string
    play: (filename: string) => string
    view: (filename: string) => string
    loading: string
    unreachable: string
    denied: string
    noPreview: string
    tooLarge: string
    unavailable: string
    htmlTitle: string
    htmlView: string
    preview: string
    source: string
    copy: string
    copyCode: string
    copied: string
    copyFailed: string
    csvTruncated: (rows: number) => string
    sheets: string
    sheetTruncated: (rows: number, columns: number) => string
    sheetEmpty: string
    documentTitle: string
    pdfTitle: string
    previousPage: string
    nextPage: string
    page: (page: number, pages: number) => string
    pageShort: (page: number, pages: number) => string
    zoomIn: string
    zoomOut: string
    zoomFit: string
    zoomLevel: (percent: number) => string
    imageTitle: string
    sidebar: string
    outline: string
    pages: string
    goToPage: (page: number) => string
  }
  review: ReviewLabels
}

export const VIEW_LABELS: Record<ViewLocale, ViewLabels> = {
  en: {
    waiting: "Waiting for data…",
    invalid: "This data could not be shown.",
    cancelled: "This tool call was cancelled.",
    chart: {
      showData: "View chart data",
      hideData: "Hide chart data",
      dataLabel: (title) => `${title} data`,
    },
    map: {
      loading: "Loading map…",
      fallbackTitle: "Map",
      showLocations: "View map locations",
      hideLocations: "Hide map locations",
      locationsLabel: (title) => `${title} locations`,
    },
    artifact: {
      refresh: "Refresh",
      download: "Download",
      open: "Open in new tab",
      fullscreen: "Full screen",
      pip: "Picture in picture",
      more: "More actions",
      audio: "Audio",
      video: "Video",
      playbackSpeed: "Playback speed",
      play: (filename) => `Play ${filename}`,
      view: (filename) => `View ${filename}`,
      loading: "Loading file…",
      unreachable: "Can't reach this file.",
      denied: "Showing this file isn't allowed.",
      noPreview: "No preview is available for this file.",
      tooLarge: "This file is too large to preview.",
      unavailable: "Preview isn't available here.",
      htmlTitle: "HTML preview",
      htmlView: "HTML view",
      preview: "Preview",
      source: "Source",
      copy: "Copy",
      copyCode: "Copy code",
      copied: "Copied",
      copyFailed: "Copy failed",
      csvTruncated: (rows) => `Showing the first ${rows} rows.`,
      sheets: "Sheets",
      sheetTruncated: (rows, columns) =>
        `Showing the first ${rows} rows and ${columns} columns. Download the file for the rest.`,
      sheetEmpty: "This sheet is empty.",
      documentTitle: "Word document",
      pdfTitle: "PDF preview",
      previousPage: "Previous page",
      nextPage: "Next page",
      page: (page, pages) => `Page ${page} of ${pages}`,
      pageShort: (page, pages) => `${page}/${pages}`,
      zoomIn: "Zoom in",
      zoomOut: "Zoom out",
      zoomFit: "Fit to view",
      zoomLevel: (percent) => `${percent}%`,
      imageTitle: "Image preview",
      sidebar: "Sidebar",
      outline: "Outline",
      pages: "Pages",
      goToPage: (page) => `Page ${page}`,
    },
    review: REVIEW_EN,
  },
  he: {
    waiting: "בהמתנה לנתונים…",
    invalid: "לא ניתן להציג את הנתונים.",
    cancelled: "הפעלת הכלי בוטלה.",
    chart: {
      showData: "הצגת נתוני התרשים",
      hideData: "הסתרת נתוני התרשים",
      dataLabel: (title) => `${title} — נתוני תרשים`,
    },
    map: {
      loading: "המפה נטענת…",
      fallbackTitle: "מפה",
      showLocations: "הצגת מיקומי המפה",
      hideLocations: "הסתרת מיקומי המפה",
      locationsLabel: (title) => `${title} — מיקומים`,
    },
    artifact: {
      refresh: "רענון",
      download: "הורדה",
      open: "פתיחה בכרטיסייה חדשה",
      fullscreen: "מסך מלא",
      pip: "תמונה בתוך תמונה",
      more: "פעולות נוספות",
      audio: "שמע",
      video: "וידאו",
      playbackSpeed: "מהירות ניגון",
      play: (filename) => `הפעלת ${filename}`,
      view: (filename) => `הצגת ${filename}`,
      loading: "הקובץ נטען…",
      unreachable: "לא ניתן לגשת לקובץ הזה.",
      denied: "אין הרשאה להציג את הקובץ הזה.",
      noPreview: "אין תצוגה מקדימה לקובץ הזה.",
      tooLarge: "הקובץ גדול מדי לתצוגה מקדימה.",
      unavailable: "תצוגה מקדימה לא זמינה כאן.",
      htmlTitle: "תצוגה מקדימה של HTML",
      htmlView: "תצוגת HTML",
      preview: "תצוגה מקדימה",
      source: "קוד מקור",
      copy: "העתקה",
      copyCode: "העתקת קוד",
      copied: "הועתק",
      copyFailed: "ההעתקה נכשלה",
      csvTruncated: (rows) => `מוצגות ${rows} השורות הראשונות.`,
      sheets: "גיליונות",
      sheetTruncated: (rows, columns) =>
        `מוצגות ${rows} השורות ו-${columns} העמודות הראשונות. להמשך, יש להוריד את הקובץ.`,
      sheetEmpty: "הגיליון הזה ריק.",
      documentTitle: "מסמך Word",
      pdfTitle: "תצוגה מקדימה של PDF",
      previousPage: "העמוד הקודם",
      nextPage: "העמוד הבא",
      page: (page, pages) => `עמוד ${page} מתוך ${pages}`,
      pageShort: (page, pages) => `${page}/${pages}`,
      zoomIn: "הגדלה",
      zoomOut: "הקטנה",
      zoomFit: "התאמה לתצוגה",
      zoomLevel: (percent) => `${percent}%`,
      imageTitle: "תצוגה מקדימה של תמונה",
      sidebar: "סרגל צד",
      outline: "תוכן עניינים",
      pages: "עמודים",
      goToPage: (page) => `עמוד ${page}`,
    },
    review: REVIEW_HE,
  },
}
