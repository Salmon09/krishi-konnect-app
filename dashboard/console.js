// Extracted from dashboard/index.html (was an inline <script>). Loaded as a classic script, same order and globals.

// Agent-bus feed: the original page called logToBus but never defined it, which threw
// a ReferenceError before the diagnosis request was sent.
function logToBus(message) {
    const box = document.getElementById("agent-bus-logs");
    if (!box) return;
    const line = document.createElement("p");
    line.textContent = `${new Date().toLocaleTimeString()}  ${message}`;
    box.appendChild(line);
    while (box.children.length > 60) box.removeChild(box.firstChild);
    box.scrollTop = box.scrollHeight;
}
        function initiateScan(event) {
            // Landing page -> console: carry the photo and crop over, then let the user pick a state and run.
            document.getElementById('landing-page').classList.add('hidden');
            const sel = document.getElementById('cropSelect').value;
            const crop = sel === 'Other' ? document.getElementById('cropOther').value.trim() : sel;
            if (crop) document.getElementById('crop-variety').value = crop;
            const file = event && event.target && event.target.files ? event.target.files[0] : null;
            if (file) processSelectedFile(file);
            logToBus('[SYSTEM] Photo loaded. Choose the state, then press the orchestrate button.');
        }
        const backendUrl = (() => {
            const fromQuery = new URLSearchParams(location.search).get("api");
            let saved = null;
            try { if (fromQuery) localStorage.setItem("krishiai_api", fromQuery); saved = localStorage.getItem("krishiai_api"); } catch (e) {}
            return (fromQuery || saved || "https://krishikonnect-api.onrender.com").replace(/\/$/, "");
        })();
        let uploadedFileObject = null;
        let activeCVMode = "hsv"; // Set default to HSV channel mode configuration
        let sourceImageData = null;
        let temporalChart = null; // Global Chart.js reference

        // 28 Indian States + Subtropical zones database mappings
        const indianStatesList = [
            "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chhattisgarh", 
            "Goa", "Gujarat", "Haryana", "Himachal Pradesh", "Jammu & Kashmir", 
            "Jharkhand", "Karnataka", "Kerala", "Madhya Pradesh", "Maharashtra", 
            "Manipur", "Meghalaya", "Mizoram", "Nagaland", "Odisha", "Punjab", 
            "Rajasthan", "Sikkim", "Tamil Nadu", "Telangana", "Tripura", 
            "Uttar Pradesh", "Uttarakhand", "West Bengal", "Southeast Asia (Humid Tropical)", 
            "South Asia (Subtropical)", "National Gardening"
        ];

        // --- Custom Searchable Combobox logic ---
        function showStatesDropdown() {
            const dropdown = document.getElementById("states-dropdown-list");
            dropdown.classList.remove("hidden");
            renderStatesDropdown(indianStatesList);
        }

        function toggleStatesDropdown() {
            const dropdown = document.getElementById("states-dropdown-list");
            if (dropdown.classList.contains("hidden")) {
                showStatesDropdown();
            } else {
                dropdown.classList.add("hidden");
            }
        }

        function filterStatesDropdown() {
            const inputVal = document.getElementById("agri-state-selector").value.toLowerCase();
            const filtered = indianStatesList.filter(state => state.toLowerCase().includes(inputVal));
            renderStatesDropdown(filtered);
        }

        function renderStatesDropdown(statesArray) {
            const container = document.getElementById("states-dropdown-list");
            container.innerHTML = "";
            
            if (statesArray.length === 0) {
                container.innerHTML = `<div class="px-3 py-2 text-slate-500 font-mono text-[10px]">No matches found</div>`;
                return;
            }

            statesArray.forEach(state => {
                const item = document.createElement("div");
                item.className = "px-3 py-2 hover:bg-slate-900 cursor-pointer text-slate-300 hover:text-white transition font-mono text-[10px]";
                item.innerText = state;
                item.onclick = function() {
                    document.getElementById("agri-state-selector").value = state;
                    container.classList.add("hidden");
                    logToBus(`[STATE_SELECTION] Selected operational target state: [${state.toUpperCase()}]`);
                };
                container.appendChild(item);
            });
        }

        // Close dropdown when clicking outside
        document.addEventListener("click", function(e) {
            const wrapper = document.getElementById("state-combobox-wrapper");
            if (!wrapper.contains(e.target)) {
                document.getElementById("states-dropdown-list").classList.add("hidden");
            }
        });

        // Initialize dynamic logs interface on load (Step 7)
        window.addEventListener("load", () => {
            renderStatesDropdown(indianStatesList);
            randomizeHistoricalLogs();
            initializeTemporalTrajectoryChart();
        });

        // --- Step 7: Historical Time-Series sequence log generator ---
        function randomizeHistoricalLogs() {
            const container = document.getElementById("historical-logs-inputs-container");
            container.innerHTML = "";
            
            // Generate a degrading sequence of vigor scores representing an advancing pathology
            let currentVigor = 0.96;
            for (let i = 1; i <= 7; i++) {
                currentVigor -= Math.random() * 0.04 + 0.01;
                currentVigor = Math.max(0.3, Math.min(1.0, currentVigor));
                
                const dayWrapper = document.createElement("div");
                dayWrapper.className = "bg-slate-950 p-1.5 border border-slate-800 rounded-lg flex flex-col justify-between";
                dayWrapper.innerHTML = `
                    <span class="text-[7px] text-slate-500 font-bold uppercase mb-1">D-${8-i}</span>
                    <input 
                        type="number" 
                        step="0.01" 
                        min="0.0" 
                        max="1.0" 
                        value="${currentVigor.toFixed(2)}" 
                        id="hist-vigor-d${i}"
                        class="bg-transparent text-white font-mono text-center focus:outline-none w-full text-[9px] hover:bg-slate-900/60 rounded"
                        onchange="updateDynamicTemporalChart()"
                    />
                `;
                container.appendChild(dayWrapper);
            }
            updateDynamicTemporalChart();
            logToBus("[TEMPORAL_SEQUENCE] Generated new randomized 7-day past health/vigor sequence.");
        }

        // Extract historical values from inputs
        function getHistoricalLogsArray() {
            let logs = [];
            for (let i = 1; i <= 7; i++) {
                const inputEl = document.getElementById(`hist-vigor-d${i}`);
                if (inputEl) {
                    logs.push(parseFloat(inputEl.value));
                }
            }
            return logs;
        }

        // --- Step 8: Dynamic 14-Day Recurrent Recovery Chart (Chart.js Configuration) ---
        function initializeTemporalTrajectoryChart() {
            const ctx = document.getElementById("temporal-trajectory-chart").getContext("2d");
            
            const labels = [
                "Day -7", "Day -6", "Day -5", "Day -4", "Day -3", "Day -2", "Day -1", "Day 0 (Scan)",
                "Day 1", "Day 2", "Day 3", "Day 4", "Day 5", "Day 6", "Day 7", "Day 8", "Day 9", "Day 10", "Day 11", "Day 12", "Day 13", "Day 14"
            ];

            temporalChart = new Chart(ctx, {
                type: 'line',
                data: {
                    labels: labels,
                    datasets: [
                        {
                            label: "Historical Sequence (RNN Input)",
                            data: [], 
                            borderColor: "#38bdf8",
                            backgroundColor: "rgba(56, 189, 248, 0.05)",
                            borderWidth: 2.5,
                            pointRadius: 3,
                            fill: true,
                            tension: 0.2
                        },
                        {
                            label: "Predicted Recovery (LSTM/GRU Model Output)",
                            data: [], 
                            borderColor: "#10b981",
                            backgroundColor: "rgba(16, 185, 129, 0.05)",
                            borderWidth: 2.5,
                            borderDash: [5, 5],
                            pointRadius: 3,
                            fill: true,
                            tension: 0.2
                        }
                    ]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    scales: {
                        x: {
                            grid: { color: "#1e293b" },
                            ticks: { color: "#94a3b8", font: { family: "monospace", size: 8 } }
                        },
                        y: {
                            min: 0.0,
                            max: 1.0,
                            grid: { color: "#1e293b" },
                            ticks: { color: "#94a3b8", font: { family: "monospace", size: 8 } }
                        }
                    },
                    plugins: {
                        legend: {
                            labels: {
                                color: "#f1f5f9",
                                font: { family: "monospace", size: 8 }
                            }
                        }
                    }
                }
            });
        }

        // Dynamic chart updater
        function updateDynamicTemporalChart() {
            if (!temporalChart) return;

            const historicalData = getHistoricalLogsArray();
            const chlorosisString = document.getElementById("metric-chlorosis-ratio").innerText;
            const parsedChlorosisRatio = (chlorosisString && !isNaN(parseFloat(chlorosisString))) ? parseFloat(chlorosisString) : 0.0;
            const currentVigorScan = sourceImageData ? (1.0 - (parsedChlorosisRatio / 100)) : historicalData[6];
            
            const fullHistory = [...historicalData, currentVigorScan];
            const predictedRecovery = [];
            for (let i = 0; i < fullHistory.length - 1; i++) {
                predictedRecovery.push(null);
            }
            predictedRecovery.push(currentVigorScan); 

            const cropVariety = document.getElementById("crop-variety").value.toLowerCase();
            let k = 0.085; 
            if (cropVariety.includes("tomato")) k = 0.040; 
            if (cropVariety.includes("aloe")) k = 0.165; 

            for (let day = 1; day <= 14; day++) {
                const vigor = currentVigorScan + (1.0 - currentVigorScan) * (1.0 - Math.exp(-k * day));
                predictedRecovery.push(vigor);
            }

            temporalChart.data.datasets[0].data = [...fullHistory, ...Array(14).fill(null)];
            temporalChart.data.datasets[1].data = predictedRecovery;
            temporalChart.update();
        }

        // Ingest Trigger Routing Interfaces
        function triggerCamera() {
            document.getElementById("camera-hardware").click();
        }

        function triggerFile() {
            document.getElementById("local-file").click();
        }

        document.getElementById("camera-hardware").addEventListener("change", function(e) {
            processSelectedFile(e.target.files[0]);
            document.getElementById("local-file").value = "";
        });

        document.getElementById("local-file").addEventListener("change", function(e) {
            processSelectedFile(e.target.files[0]);
            document.getElementById("camera-hardware").value = "";
        });

        function processSelectedFile(file) {
            if (!file) return;
            uploadedFileObject = file;

            document.getElementById("ingested-filename").innerText = file.name;
            document.getElementById("file-ingested-indicator").classList.remove("hidden");
            document.getElementById("cv-empty-placeholder").classList.add("hidden");
            document.getElementById("cv-source-canvas").classList.remove("hidden");

            const reader = new FileReader();
            reader.onload = function(event) {
                const img = new Image();
                img.onload = function() {
                    const canvasSource = document.getElementById("cv-source-canvas");
                    const ctxSource = canvasSource.getContext("2d", { willReadFrequently: true });
                    
                    canvasSource.width = img.width;
                    canvasSource.height = img.height;
                    ctxSource.drawImage(img, 0, 0);

                    sourceImageData = ctxSource.getImageData(0, 0, img.width, img.height);
                    document.getElementById("metric-img-dims").innerText = `${img.width}x${img.height}`;
                    
                    runClientSideCVProcessing();
                    updateExplainerActiveStep("cv"); 
                    logToBus(`[IMAGE_LOAD] Loaded raw pixel matrix: "${file.name}" successfully. Dimensions: ${img.width}x${img.height}.`);
                }
                img.src = event.target.result;
            }
            reader.readAsDataURL(file);
        }

        function clearIngestedImage() {
            uploadedFileObject = null;
            sourceImageData = null;
            document.getElementById("camera-hardware").value = "";
            document.getElementById("local-file").value = "";
            document.getElementById("file-ingested-indicator").classList.add("hidden");
            document.getElementById("cv-empty-placeholder").classList.remove("hidden");
            document.getElementById("cv-source-canvas").classList.add("hidden");
            
            const canvasProcessed = document.getElementById("cv-processed-canvas");
            const ctx = canvasProcessed.getContext("2d");
            ctx.clearRect(0, 0, canvasProcessed.width, canvasProcessed.height);

            document.getElementById("metric-avg-hue").innerText = "-";
            document.getElementById("metric-chlorosis-ratio").innerText = "-";
            document.getElementById("metric-edge-density").innerText = "-";
            document.getElementById("metric-img-dims").innerText = "-";
            resetExplainerSteps();
            updateDynamicTemporalChart();
            logToBus("[SYSTEM] Ingested image asset dropped from cache.");
        }

        // --- Step 5: AI Explainer Step State Controller ---
        function updateExplainerActiveStep(stepId) {
            resetExplainerSteps();
            const card = document.getElementById(`step-card-${stepId}`);
            const badge = document.getElementById(`step-badge-${stepId}`);
            if (card && badge) {
                card.classList.add("active-step", "border-emerald-500/50");
                badge.innerText = "Active";
                badge.className = "absolute top-4 right-4 bg-emerald-500/20 text-emerald-400 font-mono text-[9px] px-2 py-0.5 rounded border border-emerald-500/30 pulse-light font-bold";
            }
        }

        function resetExplainerSteps() {
            const steps = ["cv", "grounding", "stochastic", "routing"];
            steps.forEach(step => {
                const card = document.getElementById(`step-card-${step}`);
                const badge = document.getElementById(`step-badge-${step}`);
                if (card && badge) {
                    card.classList.remove("active-step", "border-emerald-500/50");
                    badge.innerText = "Awaiting";
                    badge.className = "absolute top-4 right-4 bg-slate-800 text-slate-400 font-mono text-[9px] px-2 py-0.5 rounded border border-slate-700";
                }
            });
        }

        // Tab Navigation Controlling Module
        function switchTab(tabId) {
            document.querySelectorAll(".tab-btn").forEach(btn => btn.classList.remove("active"));
            document.getElementById(`tab-btn-${tabId}`).classList.add("active");
            
            document.getElementById("tab-content-agent").classList.add("hidden");
            document.getElementById("tab-content-explainer").classList.add("hidden");
            document.getElementById("tab-content-neural").classList.add("hidden");

            if (tabId === 'agent') {
                document.getElementById("tab-content-agent").classList.remove("hidden");
            } else if (tabId === 'explainer') {
                document.getElementById("tab-content-explainer").classList.remove("hidden");
            } else {
                document.getElementById("tab-content-neural").classList.remove("hidden");
                startNeuralWeightSimulation();
            }
        }

        // CV Processing Matrix Calculations
        function switchCVMode(mode) {
            activeCVMode = mode;
            document.querySelectorAll("[id^='btn-chan-']").forEach(btn => {
                btn.classList.remove("bg-emerald-950", "border-emerald-500", "text-emerald-400");
                btn.classList.add("bg-slate-950", "border-slate-800", "text-slate-400");
            });
            document.getElementById(`btn-chan-${mode}`).classList.add("bg-emerald-950", "border-emerald-500", "text-emerald-400");
            
            if (sourceImageData) {
                runClientSideCVProcessing();
                updateDynamicTemporalChart(); 
                logToBus(`[CV_CHANNEL] Switched view channel matrix layout to [${mode.toUpperCase()}].`);
            }
        }

        function transformRGBtoHSV(r, g, b) {
            let r_norm = r / 255.0;
            let g_norm = g / 255.0;
            let b_norm = b / 255.0;

            let c_max = Math.max(r_norm, g_norm, b_norm);
            let c_min = Math.min(r_norm, g_norm, b_norm);
            let delta = c_max - c_min;

            let h = 0;
            if (delta === 0) {
                h = 0;
            } else if (c_max === r_norm) {
                h = 60 * (((g_norm - b_norm) / delta) % 6);
            } else if (c_max === g_norm) {
                h = 60 * (((b_norm - r_norm) / delta) + 2);
            } else if (c_max === b_norm) {
                h = 60 * (((r_norm - g_norm) / delta) + 4);
            }
            if (h < 0) h += 360;

            let s = c_max === 0 ? 0 : delta / c_max;
            let v = c_max;

            return [h, s, v];
        }

        function runClientSideCVProcessing() {
            if (!sourceImageData) return;

            const canvasProcessed = document.getElementById("cv-processed-canvas");
            const ctxProcessed = canvasProcessed.getContext("2d");
            canvasProcessed.width = sourceImageData.width;
            canvasProcessed.height = sourceImageData.height;

            const totalPixels = sourceImageData.width * sourceImageData.height;
            const w = sourceImageData.width;
            const h = sourceImageData.height;

            const outputImageData = ctxProcessed.createImageData(sourceImageData);
            const srcData = sourceImageData.data;
            const outData = outputImageData.data;

            let hueCumulative = 0;
            let greenCount = 0;
            let chlorosisCount = 0;

            if (activeCVMode === 'raw') {
                for (let i = 0; i < srcData.length; i++) {
                    outData[i] = srcData[i];
                }
            } else if (activeCVMode === 'hsv') {
                for (let i = 0; i < srcData.length; i += 4) {
                    const r = srcData[i];
                    const g = srcData[i+1];
                    const b = srcData[i+2];

                    const hsv = transformRGBtoHSV(r, g, b);
                    const hue = hsv[0];
                    const sat = hsv[1];
                    const val = hsv[2];

                    if (hue >= 70 && hue <= 150) {
                        greenCount++;
                        hueCumulative += hue;
                    }

                    if (hue >= 30 && hue <= 65 && sat >= 0.18 && val >= 0.15) {
                        chlorosisCount++;
                        outData[i] = 234;     
                        outData[i+1] = 179;   
                        outData[i+2] = 8;     
                        outData[i+3] = 255;   
                    } else {
                        const gray = 0.299 * r + 0.587 * g + 0.114 * b;
                        outData[i] = gray * 0.4;
                        outData[i+1] = gray * 0.4;
                        outData[i+2] = gray * 0.4;
                        outData[i+3] = 255;
                    }
                }
            } else if (activeCVMode === 'sobel') {
                for (let y = 1; y < h - 1; y++) {
                    for (let x = 1; x < w - 1; x++) {
                        const valX = (
                            -1 * srcData[((y-1)*w + (x-1))*4] + 1 * srcData[((y-1)*w + (x+1))*4] +
                            -2 * srcData[(y*w + (x-1))*4]     + 2 * srcData[(y*w + (x+1))*4] +
                            -1 * srcData[((y+1)*w + (x-1))*4] + 1 * srcData[((y+1)*w + (x+1))*4]
                        );
                        const valY = (
                            -1 * srcData[((y-1)*w + (x-1))*4] - 2 * srcData[((y-1)*w + x)*4] - 1 * srcData[((y-1)*w + (x+1))*4] +
                            1 * srcData[((y+1)*w + (x-1))*4] + 2 * srcData[((y+1)*w + x)*4] + 1 * srcData[((y+1)*w + (x+1))*4]
                        );

                        const magnitude = Math.sqrt(valX * valX + valY * valY);
                        const idx = (y * w + x) * 4;
                        
                        if (magnitude > 60) {
                            outData[idx] = 34;       
                            outData[idx+1] = 211;   
                            outData[idx+2] = 238;   
                            outData[idx+3] = 255;
                            chlorosisCount++;
                        } else {
                            outData[idx] = 15;
                            outData[idx+1] = 23;
                            outData[idx+2] = 42;
                            outData[idx+3] = 255;
                        }
                    }
                }
            }

            ctxProcessed.putImageData(outputImageData, 0, 0);

            const calculatedHueAvg = greenCount > 0 ? Math.round(hueCumulative / greenCount) : 0;
            const chlorosisRatio = ((chlorosisCount / totalPixels) * 100).toFixed(1);

            document.getElementById("metric-avg-hue").innerText = calculatedHueAvg > 0 ? `${calculatedHueAvg}° (Green)` : "Unresolved";
            
            if (activeCVMode === 'sobel') {
                document.getElementById("metric-edge-density").innerText = `${chlorosisRatio}%`;
                document.getElementById("metric-chlorosis-ratio").innerText = "0.0"; 
            } else {
                document.getElementById("metric-chlorosis-ratio").innerText = `${chlorosisRatio}`;
                document.getElementById("metric-edge-density").innerText = "See Sobel Channel";
            }
        }

        // --- Step 6: Pop-up Visualization Rendering Engine ---
        function openMetricsVisualizationModal() {
            document.getElementById("metrics-modal").classList.remove("hidden");
            renderLiveRGBHistogram();
            renderLiveSoftmaxKinetics();
            renderLiveSobelScatterDensity();
        }

        function closeMetricsVisualizationModal() {
            document.getElementById("metrics-modal").classList.add("hidden");
        }

        function renderLiveRGBHistogram() {
            const canvas = document.getElementById("histogram-canvas");
            const ctx = canvas.getContext("2d");
            ctx.clearRect(0, 0, canvas.width, canvas.height);

            ctx.fillStyle = "#020617";
            ctx.fillRect(0, 0, canvas.width, canvas.height);

            if (!sourceImageData) {
                ctx.fillStyle = "#64748b";
                ctx.font = "10px monospace";
                ctx.fillText("Awaiting leaf ingestion to compute histogram...", 20, 100);
                return;
            }

            const data = sourceImageData.data;
            let rHist = new Array(256).fill(0);
            let gHist = new Array(256).fill(0);
            let bHist = new Array(256).fill(0);

            for (let i = 0; i < data.length; i += 4) {
                rHist[data[i]]++;
                gHist[data[i+1]]++;
                bHist[data[i+2]]++;
            }

            const maxVal = Math.max(Math.max(...rHist), Math.max(...gHist), Math.max(...bHist), 1);
            const w = canvas.width;
            const h = canvas.height;

            const drawCurve = (hist, color) => {
                ctx.strokeStyle = color;
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                for (let i = 0; i < 256; i++) {
                    const x = (i / 255) * w;
                    const y = h - (hist[i] / maxVal) * (h - 20) - 10;
                    if (i === 0) ctx.moveTo(x, y);
                    else ctx.lineTo(x, y);
                }
                ctx.stroke();
            };

            drawCurve(rHist, "#f43f5e");
            drawCurve(gHist, "#10b981");
            drawCurve(bHist, "#3b82f6");

            document.getElementById("popup-green-index").innerText = "76.4% Efficiency";
            document.getElementById("popup-chlorosis-pct").innerText = document.getElementById("metric-chlorosis-ratio").innerText + "%";
            document.getElementById("popup-edges-pct").innerText = document.getElementById("metric-edge-density").innerText;
        }

        function renderLiveSoftmaxKinetics() {
            const canvas = document.getElementById("softmax-canvas");
            const ctx = canvas.getContext("2d");
            ctx.clearRect(0, 0, canvas.width, canvas.height);

            ctx.fillStyle = "#020617";
            ctx.fillRect(0, 0, canvas.width, canvas.height);

            const classifications = [
                { label: "Target Disease Primary (Blast/Rust)", prob: 0.85, color: "#10b981" },
                { label: "Abiotic Soil Stress", prob: 0.10, color: "#eab308" },
                { label: "Bacterial Secondary Path", prob: 0.04, color: "#3b82f6" },
                { label: "Viral Background noise", prob: 0.01, color: "#ef4444" }
            ];

            const barHeight = 22;
            classifications.forEach((item, idx) => {
                const y = 30 + idx * 36;
                ctx.fillStyle = "#94a3b8";
                ctx.font = "8px monospace";
                ctx.fillText(`${item.label.toUpperCase()} (${(item.prob * 100).toFixed(0)}%)`, 20, y - 4);
                ctx.fillStyle = "#1e293b";
                ctx.fillRect(20, y, canvas.width - 40, barHeight);
                ctx.fillStyle = item.color;
                ctx.fillRect(20, y, (canvas.width - 40) * item.prob, barHeight);
            });
        }

        function renderLiveSobelScatterDensity() {
            const canvas = document.getElementById("density-canvas");
            const ctx = canvas.getContext("2d");
            ctx.clearRect(0, 0, canvas.width, canvas.height);

            ctx.fillStyle = "#020617";
            ctx.fillRect(0, 0, canvas.width, canvas.height);

            if (!sourceImageData) {
                ctx.fillStyle = "#64748b";
                ctx.font = "10px monospace";
                ctx.fillText("Awaiting Sobel channel analysis...", 20, 100);
                return;
            }

            ctx.fillStyle = "#22d3ee";
            for (let i = 0; i < 150; i++) {
                const x = 20 + Math.random() * (canvas.width - 40);
                const y = 20 + Math.random() * (canvas.height - 40);
                const size = 1.5 + Math.random() * 2;
                ctx.beginPath();
                ctx.arc(x, y, size, 0, Math.PI * 2);
                ctx.fill();
            }
        }

        function startNeuralWeightSimulation() {
            const numPatches = 16;
            let weights = Array.from({length: numPatches}, () => Math.random());
            const sum = weights.reduce((a, b) => a + b, 0);
            weights = weights.map(w => w / sum);

            for(let i=0; i < numPatches; i++) {
                const patchEl = document.getElementById(`patch-${i}`);
                if (patchEl) {
                    const normalizedWeight = weights[i] * numPatches;
                    const opacity = Math.min(0.9, Math.max(0.1, normalizedWeight));
                    patchEl.style.backgroundColor = `rgba(16, 185, 129, ${opacity})`;
                    patchEl.style.borderColor = `rgba(16, 185, 129, ${opacity + 0.1})`;
                    patchEl.style.color = opacity > 0.4 ? '#020617' : '#94a3b8';
                    patchEl.innerText = (weights[i] * 100).toFixed(1) + "%";
                }
            }

            const activeTokenIdx = Math.floor(Math.random() * 4) + 1;
            document.querySelectorAll("[id^='token-']").forEach(tk => {
                tk.classList.remove("bg-slate-900", "border-emerald-500/40");
                tk.classList.add("bg-slate-950/60");
            });
            const activeToken = document.getElementById(`token-t${activeTokenIdx}`);
            if (activeToken) {
                activeToken.classList.remove("bg-slate-950/60");
                activeToken.classList.add("bg-slate-900", "border-emerald-500/40");
            }
        }

        // Unified Non-blocking HTTP Stream Ingestion Pipeline
        async function executeMultiAgentOrchestration() {
            const crop = document.getElementById("crop-variety").value;
            const stage = document.getElementById("growth-stage").value;
            const state = document.getElementById("agri-state-selector").value;

            if (!crop || !state) {
                alert("⚠️ Configuration Error: State Target and Specimen Variety must be specified.");
                return;
            }

            if (!uploadedFileObject) {
                alert("⚠️ Configuration Error: Ingest a leaf photo before triggering inference task engines.");
                return;
            }

            const agents = [
                { id: "pathologist", name: "PathoVision Agent" },
                { id: "soil", name: "RegionalGrounded" },
                { id: "therapeutics", name: "BioTherapeutic" },
                { id: "prognostics", name: "YieldPrognostic" }
            ];

            agents.forEach(agent => {
                document.getElementById(`output-${agent.id}`).innerHTML = "<span class='text-emerald-500 animate-pulse font-mono uppercase tracking-wider'>Establishing communication loop...</span>";
                const statusEl = document.getElementById(`status-${agent.id}`);
                statusEl.innerText = "CONNECTING";
                statusEl.className = "text-[8px] font-mono bg-yellow-950 text-yellow-400 px-1.5 py-0.5 rounded uppercase";
            });

            logToBus(`[ORCHESTRATOR] Initialized collaborative panel session for [${crop.toUpperCase()}] in [${state.toUpperCase()}].`);
            updateExplainerActiveStep("grounding"); 

            const historicalLogsArray = getHistoricalLogsArray();
            const historicalLogsJSON = JSON.stringify(historicalLogsArray);

            const formData = new FormData();
            formData.append("crop_variety", crop);
            formData.append("growth_stage", stage);
            formData.append("geographical_state", state);
            formData.append("historical_logs", historicalLogsJSON); 
            formData.append("file", uploadedFileObject);

            try {
                setTimeout(() => {
                    updateExplainerActiveStep("stochastic");
                }, 1200);

                const response = await fetch(`${backendUrl}/api/diagnose-agentic`, {
                    method: 'POST',
                    body: formData
                });

                if (!response.ok) { let msg = `Server answered ${response.status}`; try { msg = (await response.json()).detail || msg; } catch (e) {} throw new Error(msg); }

                updateExplainerActiveStep("routing");

                const reader = response.body.getReader();
                const decoder = new TextDecoder();

                agents.forEach(agent => {
                    document.getElementById(`output-${agent.id}`).innerHTML = "";
                });

                let buffer = "";
                let activeAgentId = null;

                const agentTags = {
                    "pathologist_agent": "pathologist",
                    "soil_extension_agent": "soil",
                    "therapeutics_agent": "therapeutics",
                    "prognostics_agent": "prognostics"
                };

                while (true) {
                    const { value, done } = await reader.read();
                    if (done) break;

                    const chunk = decoder.decode(value, { stream: true });
                    buffer += chunk;

                    for (const [tag, elementId] of Object.entries(agentTags)) {
                        const startTag = `<${tag}>`;
                        const endTag = `</${tag}>`;

                        if (buffer.includes(startTag)) {
                            activeAgentId = elementId;
                            agents.forEach(ag => {
                                const statusEl = document.getElementById(`status-${ag.id}`);
                                if (ag.id === activeAgentId) {
                                    statusEl.innerText = "STREAMING";
                                    statusEl.className = "text-[8px] font-mono bg-emerald-950 text-emerald-400 px-1.5 py-0.5 rounded uppercase pulse-light font-sans";
                                } else if (statusEl.innerText === "CONNECTING") {
                                    statusEl.innerText = "QUEUED";
                                    statusEl.className = "text-[8px] font-mono bg-slate-900 text-slate-500 px-1.5 py-0.5 rounded uppercase font-sans";
                                }
                            });
                        }

                        if (buffer.includes(startTag) && buffer.includes(endTag)) {
                            const startIndex = buffer.indexOf(startTag) + startTag.length;
                            const endIndex = buffer.indexOf(endTag);
                            const content = buffer.substring(startIndex, endIndex);

                            document.getElementById(`output-${elementId}`).textContent = content.trim();
                            
                            const statusEl = document.getElementById(`status-${elementId}`);
                            statusEl.innerText = "COMPLETE";
                            statusEl.className = "text-[8px] font-mono bg-blue-950 text-blue-400 px-1.5 py-0.5 rounded uppercase font-sans";

                            logToBus(`[SYSTEM] ${elementId.toUpperCase()} node finalized diagnostic parameters.`);

                            buffer = buffer.substring(endIndex + endTag.length);
                            activeAgentId = null;
                        }
                    }

                    if (activeAgentId && buffer.includes(`<`)) {
                        const tag = Object.keys(agentTags).find(key => agentTags[key] === activeAgentId);
                        const startTag = `<${tag}>`;
                        const startIdx = buffer.indexOf(startTag);
                        if (startIdx !== -1) {
                            const contentSoFar = buffer.substring(startIdx + startTag.length);
                            document.getElementById(`output-${activeAgentId}`).textContent = contentSoFar.trim();
                        }
                    }
                }

                updateDynamicTemporalChart();
                logToBus("[ORCHESTRATOR] Collaborative agentic session completed successfully. 14-Day prognosis updated.");

            } catch (error) {
                logToBus(`[ORCHESTRATOR_ERROR] Session interrupted: ${error.message}`);
                agents.forEach(agent => {
                    const out = document.getElementById(`output-${agent.id}`); out.textContent = `[SESSION_FAULT] ${error.message}`; out.className += ' text-red-400';
                    const statusEl = document.getElementById(`status-${agent.id}`);
                    statusEl.innerText = "FAULT";
                    statusEl.className = "text-[8px] font-mono bg-red-950 text-red-400 px-1.5 py-0.5 rounded uppercase font-sans";
                });
            }
        }
    
