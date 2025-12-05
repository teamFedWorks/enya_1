## Video Job Operations (192.168.27.13:3001)

This guide explains how to use the orchestrator We are hosting on `http://192.168.27.13:3001` to add GPU nodes, create different types of jobs, and download finished outputs.

---

### 1. Accessing the UI
- Make sure the Docker stack is running (`docker-compose up -d`) on the host.
- Open your browser to `http://192.168.27.13:3001`. (VPN is required)
- Use the navigation bar to switch between **Dashboard**, **Create Job**, and **Settings**.

---

### 2. Adding GPU Nodes (Settings → Add Node)
1. Navigate to **Settings** and click **Add Node**.
2. Fill in:
   - `Node Name`: Friendly label (e.g., `GPU - 192.168.27.12`).
   - `Host`: IP of the worker (e.g., `192.168.27.12`, `192.168.27.14`, etc.).
   - `Connection Type`: Usually `HTTP API` for Docker workers running `remote_api_server.py` on port `9090`.
   - `API Port`: Typically `9090` unless you changed the container port mapping.
   - Optional metadata: GPU model, location text.
3. Submit the form; the orchestrator automatically tests the connection.
4. Back on the node table you can:
   - Click the **test-tube** icon to re-run the `/health` check.
   - Click the **check-circle** icon to run the deeper verification (ensures `/workspace`, `pipeline.py`, etc., exist).
   - Delete nodes with the trash icon.

> **Prerequisite on each GPU node:** Run `remote_api_server.py` inside the Docker container (or host) you want to control, listening on the port you configure in the UI.

---

### 3. Creating Jobs (Create Job page)
Pick the processing mode at the top of the form:

| Mode | When to use | Key behavior |
| --- | --- | --- |
| `Single Job` | One video per worker | You choose the node and input method. |
| `Rapid Restore` | One large video split across all idle GPUs | Orchestrator uploads once, splits, distributes parts, and merges automatically. |
| `Batch (CSV)` | Run many YouTube links/manual entries from a CSV/Excel file | Upload or point to the master CSV on a worker; pipeline iterates per row. |

#### Input methods (Single Job mode) (**First Select the node before uploading**)
- `Upload Video`: Upload MP4/AVI/MOV/MKV/WebM (≤10 GB). File is shipped to the selected node (or to orchestrator if Rapid Restore).
- `Manual Path`: Provide a path that already exists on the remote worker (e.g., `/workspace/input_videos/file.mp4`).
- `YouTube URL`: Paste a full YouTube link; the worker downloads and processes it.

*(Rapid Restore locks input to Upload because splitting happens on the orchestrator.)*

#### Batch CSV specifics
1. Click **Download sample (.xlsx)** to review the column layout.
2. Select a node (this node’s `/workspace` master CSV will be replaced).
3. Upload `.csv` or `.xlsx`:
   - Excel files are converted automatically.
   - The uploaded file path is shown (e.g., `/workspace/first_youtube_urls.csv`).
4. Submit the job; the remote pipeline reads the master CSV and runs each entry sequentially.

#### Pipeline options (FALSE by Default)
- **Face Restore**: toggle to enhance faces.
- **Background Upscale**: toggle + scale value (1.0–4.0) using Real-ESRGAN.
- **CLAHE Enhancement**: toggle for contrast boosting.

#### Email notifications
- In the **Email Notifications** card, choose **Yes** and enter the address that should receive alerts.
- The orchestrator sends an email when a job completes successfully or fails (single, rapid, and batch modes).
- Leave it on **No** to skip sending emails for that submission.

#### Submission reminders
- Ensure a node is selected (Rapid Restore uses the orchestrator for uploads but still needs a staging node reference).
- For Upload mode, wait for the progress indicator to hit 100 % (file path is stored automatically).
- Batch jobs require the CSV path field to be filled (handled for you after upload).

---

### 4. Monitoring Jobs (Dashboard)
- **Stats cards** show overall counts; the node grid shows online/offline state plus active jobs.
- The jobs table lists the latest jobs (sortable tabs for Running, Pending, etc.).
  - Click a job row to expand logs and metadata.
  - Rapid Restore jobs have an expand arrow to show per-part progress (each GPU assignment).
  - Batch jobs display the CSV path and per-row results.
- Job logs populate once a run finishes or fails. While a job is in-flight you may only see placeholders; wait for completion/failure (or check the remote node directly) if the drawer is empty.
- Actions per job:
  - **Sync** (circular arrows) – pull remote status when a job is still running on a worker.
  - **Cancel** – stop a running job.
  - **Download / Share** – available once completed.
  - **Delete** – remove historical entries (completed/failed/cancelled).

---

### 5. Downloading Outputs
- **Single Job / Rapid Restore**: When status becomes `Completed`, the Download icon appears in the job row and in the detail drawer. Clicking it opens `/api/jobs/{jobId}/download`, triggering the browser download.
- **Rapid Restore details**: The “Download Final Output” button is also available in the expanded parts panel once merging finishes.
- **Batch jobs**:
  - Use the job-level Download icon to fetch the full batch archive (if configured).
  - Inside the job drawer, each CSV entry shows its `finalOutput` path. Click the **Download video** button next to that entry to fetch a specific output via `/api/jobs/{jobId}/download?videoPath=<path>`.
- If a download button is disabled, the remote node has not yet produced an `outputPath`. Wait for the job to reach 100 %.

---

### 6. Quick Checklist
- [ ] Nodes added in Settings (`HTTP API` + correct port, or SSH credentials).
- [ ] `remote_api_server.py` running on each GPU node so `/health` returns `status: "ok"`.
- [ ] For Rapid Restore, ensure multiple nodes show `Online` and `Idle` for optimal splitting.
- [ ] Uploads finish before submitting the form.
- [ ] Use Dashboard to monitor progress, sync statuses, and download outputs.

Following the steps above lets the orchestrator at `192.168.27.13:3001` dispatch work to all GPUs on `192.168.27.12`, `.13`, `.14`, `.74`, `.200` without relying on the previous ngrok proxy.

