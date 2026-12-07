/**
 * @file The documents table used by both knowledge consoles.
 *
 * @remarks
 * Presentational and fully controlled by props, so the same table serves two very
 * different permissions: the institution console passes real handlers, and the
 * admin console passes no-ops so an operator can read a tenant's documents without
 * being offered a delete button that would act on them.
 *
 * `showInstitution` adds the Institution column, which is only meaningful
 * cross-tenant — the institution console already knows whose documents it is
 * looking at.
 *
 * A row's status chip is the ingestion stage, so "queued" and "graphing" are
 * normal states and not errors; only `failed` means a document needs attention.
 * Rows are keyboard-openable because the detail view carries the citations.
 */
import { CircleNotch, Trash, ArrowClockwise, CaretRight, UploadSimple } from "@phosphor-icons/react"
import { StatusChip, ShareChip, Meta, EmptyState } from "./ui"

const COLUMNS = ["Document", "Type", "Pages", "Concepts", "Sharing", "Status", ""]

function formatCount(value) {
  return Number(value ?? 0).toLocaleString()
}

/**
 * Documents tab: upload control plus the canonical console table.
 */
export default function DocumentsTable({
  documents,
  loading,
  error,
  busy,
  onUpload,
  onOpen,
  onReingest,
  onDelete,
  onToggleShare,
  showInstitution = false,
}) {
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="btn btn-primary h-10 cursor-pointer">
          <UploadSimple size={15} weight="bold" aria-hidden="true" />
          Upload a document
          <input
            type="file"
            className="sr-only"
            accept=".pdf,.png,.jpg,.jpeg,.webp,.bmp,.tif,.tiff,.gif,.docx,.txt,.md,.csv"
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ""
              if (file) onUpload(file)
            }}
          />
        </label>
        <Meta>PDF · DOCX · PNG/JPG · TXT · MD · CSV</Meta>
      </div>

      {error && (
        <p role="alert" className="mt-4 border border-red-200 bg-red-50 px-4 py-3 text-step--1 text-red-700">
          {error}
        </p>
      )}

      <div className="mt-5 overflow-x-auto border border-line">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-line bg-paper-2">
              {(showInstitution ? ["Document", "Institution", ...COLUMNS.slice(1)] : COLUMNS).map((heading, index) => (
                <th
                  key={`${heading}-${index}`}
                  scope="col"
                  className="px-4 py-3 font-mono text-[0.66rem] uppercase tracking-[0.14em] text-ink-500"
                >
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading && !documents?.length && (
              <tr>
                <td colSpan={showInstitution ? 8 : 7} className="px-4 py-10 text-center text-step--1 text-ink-500">
                  <CircleNotch size={16} weight="bold" className="inline animate-spin" aria-hidden="true" /> Loading
                </td>
              </tr>
            )}

            {!loading && documents?.length === 0 && (
              <tr>
                <td colSpan={showInstitution ? 8 : 7} className="px-4 py-10 text-center text-step--1 text-ink-500">
                  No documents yet — upload one to build the graph.
                </td>
              </tr>
            )}

            {documents?.map((document) => (
              <tr
                key={document.id}
                onClick={() => onOpen(document.id)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") onOpen(document.id)
                }}
                tabIndex={0}
                className="cursor-pointer border-b border-line transition-colors last:border-0 hover:bg-paper-2 focus-visible:bg-paper-2"
              >
                <td className="px-4 py-3">
                  <span className="block max-w-[44ch] truncate text-step--1 text-ink-950">{document.title}</span>
                  <span className="block max-w-[44ch] truncate text-[0.72rem] text-ink-500">
                    {document.filename || document.kind}
                  </span>
                  {document.job?.error && (
                    <span className="mt-1 block max-w-[52ch] truncate text-[0.72rem] text-red-700">
                      {document.job.error}
                    </span>
                  )}
                </td>

                {showInstitution && (
                  <td className="px-4 py-3 text-step--1 text-ink-600">{document.institutionName}</td>
                )}

                <td className="px-4 py-3">
                  <span className="border border-line-2 bg-paper-3 px-2 py-0.5 font-mono text-[0.62rem] uppercase tracking-[0.12em] text-ink-600">
                    {document.kind}
                  </span>
                </td>
                <td className="px-4 py-3 text-step--1 tabular text-ink-700">{document.pageCount || "—"}</td>
                <td className="px-4 py-3 text-step--1 tabular text-ink-700">{formatCount(document.nodeCount)}</td>

                <td className="px-4 py-3">
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation()
                      onToggleShare(document)
                    }}
                    disabled={busy === `share-${document.id}`}
                    className="transition-opacity hover:opacity-70 disabled:opacity-40"
                    aria-label={`Toggle sharing for ${document.title}`}
                  >
                    <ShareChip shareState={document.shareState} />
                  </button>
                </td>

                <td className="px-4 py-3">
                  <StatusChip status={document.status} />
                </td>

                <td className="px-4 py-3">
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation()
                        onReingest(document.id)
                      }}
                      disabled={busy === `reingest-${document.id}`}
                      className="text-ink-400 transition-colors hover:text-ink-950 disabled:opacity-30"
                      aria-label={`Re-extract ${document.title}`}
                      title="Re-run extraction and graph build"
                    >
                      {busy === `reingest-${document.id}` ? (
                        <CircleNotch size={14} weight="bold" className="animate-spin" />
                      ) : (
                        <ArrowClockwise size={14} weight="bold" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation()
                        onDelete(document)
                      }}
                      disabled={busy === `delete-${document.id}`}
                      className="text-ink-400 transition-colors hover:text-red-700 disabled:opacity-30"
                      aria-label={`Delete ${document.title}`}
                    >
                      {busy === `delete-${document.id}` ? (
                        <CircleNotch size={14} weight="bold" className="animate-spin" />
                      ) : (
                        <Trash size={14} weight="bold" />
                      )}
                    </button>
                    <CaretRight size={15} weight="bold" className="text-ink-400" aria-hidden="true" />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {!documents?.length && !loading && (
        <div className="mt-4">
          <EmptyState>Upload a PDF, slide deck or notes to start building your concept graph.</EmptyState>
        </div>
      )}
    </div>
  )
}
