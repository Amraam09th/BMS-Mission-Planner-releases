# Falcon activity for Tactical Vector 0.2.1

This is a community contribution for the Windows x64 release. It adds a collapsible activity panel for Falcon I/O. The panel shows the current file or stage, completed and total items, failures, and an estimated time remaining once it has measured progress. File reviews keep their explicit confirmation and check the selected flight, pilot and destination again before writing.

The changes cover reference loading, campaign import, map detail reads, and pilot, mission and kneeboard file operations. Campaign parsing yields between batches and reuses the decoded records when opening the map. The desktop bridge reads reference files at their known locations when available and retains Tactical Vector's discovery logic for other layouts.

At detailed map zoom, objective and model readers share one directory lookup per theater and up to four concurrent file reads. Chart prefetch selects the nearest 40 visible objective instances before checking the cache. Returning to the same view reuses those classes. Panning drops obsolete queued work and preserves requests from open datacards.

Validation messages appear as in-app notifications. Naming, replacing, and deleting items use the activity panel. You can keep using the planner while a decision is open. If you change the relevant selection or edit the item, the earlier approval expires.

Opening the map updates the pilot data without rebuilding a hidden DTC editor. The Datacards page and its thumbnails share table data for a single redraw. Flight panels that need the same aircraft definition share the file read. Changing the Falcon folder clears those results.

On first opening Briefing, the planner displays the tab and prepares its report a row at a time. It checks for navigation between rows. Printing continues to use the complete report.

## Review in the application source tree

Use Node.js 22 or later. From this directory, run the following against the original 0.2.1 frontend. Choose a new output filename.

```powershell
node apply.cjs path/to/index.html path/to/index.activity.html
git diff --no-index -- path/to/index.html path/to/index.activity.html
```

The second command returns exit code 1 when it displays changes. The generated HTML can be used as the frontend entry point in the maintainer's normal Tauri build. The transforms check their integration points and stop when the expected source has changed.

## Try with the Windows release

The release builder accepts the stock 0.2.1 executable and verifies its SHA-256 before applying the same frontend changes. With the output beside the installed executable, the local build uses the installation's existing `Data` directory. Close Tactical Vector before opening the new copy.

```powershell
node build.cjs "path/to/mission-planner.exe" "path/to/mission-planner-activity.exe"
```

Both commands support an optional optimization for rebuilding the objective-file cache. Pass `--bms-root` with the Falcon installation path. For the HTML command also pass `--cache-dir` with Tactical Vector's populated `Data/Cache` directory. The executable command defaults to the cache beside the input executable. This option walks the local objective files and verifies their order and contents against the existing native cache. A match lets subsequent cold loads read those files in small batches with visible progress. Other installations and changed folder layouts use native discovery.

The opt-in output contains local directory paths and timestamps. Use the default invocation for a portable output.

## Verification

Run the Node regression suite from this directory.

```powershell
node --test
```

Open `test/activity-panel.html` in Edge or Chrome for the browser checks. They exercise concurrent jobs, ETA, partial completion, and a background control during file review.

For a native smoke test, use a copy of a campaign in a separate planner profile. Open a flight, zoom into map detail, pan away, and revisit the same area. Verify that nearby detail appears, repeated zooms at the same location settle, and the window responds to input. On both a fresh and a populated planner cache, check the final source count and the campaign record count against the stock build.

Open Datacards, Briefing, and DTC for the same flight. Compare the finished content with the original release. Open a rename or delete review, use another control, and cancel. Reopen the review, change the selection or edit the item, and confirm that the outdated approval leaves the data intact.
