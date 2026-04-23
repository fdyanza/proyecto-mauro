const video = document.getElementById('video');
const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d', { willReadFrequently: true });
const statusText = document.getElementById('status');
const toggleBtn = document.getElementById('toggle-camera-btn');
const exitPianoBtn = document.getElementById('exit-piano-btn');
const targetBox = document.getElementById('target-box');
const noteIndicator = document.getElementById('note-indicator');

// Canvas oculto para procesar colores sin afectar la visualización
const tempCanvas = document.createElement('canvas');
const tempCtx = tempCanvas.getContext('2d', { willReadFrequently: true });

let stream = null;
let currentActiveColor = null;
let colorInterval = null;
let isPianoMode = false;

// --- DICCIONARIOS DE COLORES (USANDO HUE - Tonalidad) ---
// Evita falsos positivos con el cabello exigiendo saturación y luminosidad específicas
const mainColors = [
    { name: 'red', minH: 0, maxH: 15, altMinH: 340, altMaxH: 360 }, // Rojo (excluye marrón de cabello)
    { name: 'yellow', minH: 40, maxH: 70 },
    { name: 'green', minH: 90, maxH: 160 },
    { name: 'blue', minH: 190, maxH: 260 }
];

// Colores para los dedos (Puedes ponerte papelitos de estos colores)
const fingerColors = [
    { name: 'Do', freq: 261.63, minH: 0, maxH: 15, altMinH: 340, altMaxH: 360, colorCode: 'red' },   // Rojo
    { name: 'Re', freq: 293.66, minH: 90, maxH: 160, colorCode: 'green' },                          // Verde
    { name: 'Mi', freq: 329.63, minH: 190, maxH: 260, colorCode: 'blue' },                          // Azul
    { name: 'Fa', freq: 349.23, minH: 270, maxH: 330, colorCode: 'purple' },                        // Morado/Rosa
    { name: 'Sol', freq: 392.00, minH: 20, maxH: 40, colorCode: 'orange' }                          // Naranja
];

// --- SINTETIZADOR POLIFÓNICO (5 Voces) ---
const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
let synthNodes = []; // Aquí guardaremos 5 osciladores listos para cada dedo

function initPolySynth() {
    if (synthNodes.length > 0) return; // Si ya existen, no crearlos de nuevo
    for(let i=0; i<5; i++) {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'triangle'; // Sonido suave de piano/sintetizador
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        gain.gain.value = 0; // Silenciados al inicio
        osc.start();
        synthNodes.push({ osc, gain });
    }
}

function silenceAllFingers() {
    synthNodes.forEach(node => {
        node.gain.gain.setTargetAtTime(0, audioCtx.currentTime, 0.05);
    });
}

// --- CONVERSIÓN DE COLOR RGB A HSL ---
// Esta fórmula es la clave para ignorar el color de piel o sombras negras/marrones
function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    let max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h, s, l = (max + min) / 2;
    if (max == min) { h = s = 0; } 
    else {
        let d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        switch (max) {
            case r: h = (g - b) / d + (g < b ? 6 : 0); break;
            case g: h = (b - r) / d + 2; break;
            case b: h = (r - g) / d + 4; break;
        }
        h /= 6;
    }
    return { h: h * 360, s: s * 100, l: l * 100 };
}

// Función para leer el color exacto en la punta del dedo
function getHslAtPoint(x, y) {
    const px = Math.floor(x * tempCanvas.width);
    const py = Math.floor(y * tempCanvas.height);
    // Tomamos un recuadro de 10x10 píxeles para tener un color promedio y no un píxel aislado
    const size = 10;
    const frame = tempCtx.getImageData(Math.max(0, px - 5), Math.max(0, py - 5), size, size);
    let r = 0, g = 0, b = 0, count = frame.data.length / 4;
    for(let i=0; i<frame.data.length; i+=4) {
        r += frame.data[i]; g += frame.data[i+1]; b += frame.data[i+2];
    }
    return rgbToHsl(r/count, g/count, b/count);
}

// --- DETECCIÓN DE MANOS (MediaPipe) ---
const hands = new Hands({locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`});
hands.setOptions({ maxNumHands: 1, modelComplexity: 1, minDetectionConfidence: 0.7, minTrackingConfidence: 0.7 });

hands.onResults((results) => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (!isPianoMode) {
        silenceAllFingers();
        return;
    }

    if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
        const landmarks = results.multiHandLandmarks[0];
        // Índices de la punta de los dedos: Pulgar(4), Índice(8), Medio(12), Anular(16), Meñique(20)
        const tips = [4, 8, 12, 16, 20]; 
        let activeNotes = [];

        tips.forEach((tipIndex, i) => {
            const pt = landmarks[tipIndex];
            const hsl = getHslAtPoint(pt.x, pt.y);
            
            let matchedNote = null;
            let drawColor = 'rgba(255,255,255,0.5)'; // Color por defecto si no detecta nada

            // Buscamos si el color en la punta del dedo coincide con nuestro diccionario musical
            // Exigimos que la saturación sea mayor a 35% para que no detecte la piel
            if (hsl.s > 35 && hsl.l > 20 && hsl.l < 85) {
                for (let fc of fingerColors) {
                    if ((hsl.h >= fc.minH && hsl.h <= fc.maxH) || (fc.altMinH && hsl.h >= fc.altMinH && hsl.h <= fc.altMaxH)) {
                        matchedNote = fc;
                        drawColor = fc.colorCode;
                        break;
                    }
                }
            }

            // Dibujar el punto en el dedo
            ctx.beginPath();
            ctx.arc(pt.x * canvas.width, pt.y * canvas.height, 15, 0, 2 * Math.PI);
            ctx.fillStyle = drawColor;
            ctx.fill();

            // Tocar nota si se detectó color
            if (matchedNote) {
                synthNodes[i].osc.frequency.setTargetAtTime(matchedNote.freq, audioCtx.currentTime, 0.02);
                synthNodes[i].gain.gain.setTargetAtTime(0.2, audioCtx.currentTime, 0.05); // Volumen al 20% por dedo
                activeNotes.push(`${matchedNote.name}`);
            } else {
                synthNodes[i].gain.gain.setTargetAtTime(0, audioCtx.currentTime, 0.05); // Silencio
            }
        });

        if(activeNotes.length > 0) {
            noteIndicator.innerText = `🎵 Sonando: ${activeNotes.join(', ')}`;
        } else {
            noteIndicator.innerText = `🎵 Muestra colores en tus dedos`;
        }
    } else {
        silenceAllFingers();
        noteIndicator.innerText = `🎵 Esperando tu mano...`;
    }
});

// --- ANÁLISIS DEL COLOR CENTRAL ---
function analyzeColor() {
    if (!stream || video.paused || isPianoMode) return; // Si estamos en piano, dejamos de buscar tarjetas centrales

    tempCanvas.width = video.videoWidth;
    tempCanvas.height = video.videoHeight;
    tempCtx.drawImage(video, 0, 0, tempCanvas.width, tempCanvas.height);

    const boxSize = 60;
    const centerX = (tempCanvas.width / 2) - (boxSize / 2);
    const centerY = (tempCanvas.height / 2) - (boxSize / 2);

    const frame = tempCtx.getImageData(centerX, centerY, boxSize, boxSize);
    let r = 0, g = 0, b = 0, totalPixels = frame.data.length / 4;

    for (let i = 0; i < frame.data.length; i += 4) {
        r += frame.data[i]; g += frame.data[i + 1]; b += frame.data[i + 2];
    }
    
    // Obtenemos el color central promedio en formato HSL
    const hsl = rgbToHsl(r / totalPixels, g / totalPixels, b / totalPixels);

    // Ignorar si es muy oscuro, muy blanco o poco saturado (sombras, pared, cabello)
    if (hsl.s < 35 || hsl.l < 15 || hsl.l > 85) return;

    for (let mc of mainColors) {
        if ((hsl.h >= mc.minH && hsl.h <= mc.maxH) || (mc.altMinH && hsl.h >= mc.altMinH && hsl.h <= mc.altMaxH)) {
            if (currentActiveColor !== mc.name) {
                activateMode(mc.name);
            }
            break;
        }
    }
}

function activateMode(colorName) {
    resetSounds();
    currentActiveColor = colorName;
    document.getElementById(`card-${colorName}`).classList.add('active');

    if (colorName === 'yellow') {
        // ACTIVAR MODO PIANO BLOQUEADO
        isPianoMode = true;
        statusText.innerText = `MODO PIANO ACTIVADO`;
        targetBox.style.opacity = '0'; 
        noteIndicator.style.display = 'block'; 
        exitPianoBtn.style.display = 'block'; // Mostrar botón para salir
    } else {
        statusText.innerText = `Reproduciendo: Naturaleza`;
        const audio = document.getElementById(`audio-${colorName}`);
        if(audio) { audio.currentTime = 0; audio.play().catch(e => console.log("Clic en pantalla")); }
    }
}

// Botón para salir del modo piano
exitPianoBtn.addEventListener('click', () => {
    isPianoMode = false;
    currentActiveColor = null;
    exitPianoBtn.style.display = 'none';
    resetSounds();
    statusText.innerText = "Buscando tarjeta de color...";
});

function resetSounds() {
    colorsToClear = ['green', 'blue', 'red', 'yellow'];
    colorsToClear.forEach(c => {
        document.getElementById(`card-${c}`).classList.remove('active');
        const audio = document.getElementById(`audio-${c}`);
        if(audio) audio.pause();
    });
    silenceAllFingers();
    targetBox.style.opacity = '1';
    noteIndicator.style.display = 'none';
}

// --- CONTROL DE CÁMARA ---
toggleBtn.addEventListener('click', async () => {
    if (stream) {
        stream.getTracks().forEach(track => track.stop());
        stream = null; video.srcObject = null;
        clearInterval(colorInterval);
        toggleBtn.innerText = "Encender Cámara"; toggleBtn.classList.remove('active');
        statusText.innerText = "Cámara apagada";
        isPianoMode = false; exitPianoBtn.style.display = 'none';
        resetSounds();
    } else {
        try {
            stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" } });
            video.srcObject = stream;
            toggleBtn.innerText = "Apagar Cámara"; toggleBtn.classList.add('active');
            statusText.innerText = "Buscando color en el cuadro...";
            
            initPolySynth(); // Inicializar osciladores al dar clic
            if(audioCtx.state === 'suspended') audioCtx.resume();

            video.addEventListener('play', () => {
                canvas.width = video.clientWidth; canvas.height = video.clientHeight;
                colorInterval = setInterval(analyzeColor, 500);
                
                async function sendToMediaPipe() {
                    if(stream) {
                        // Solo procesar manos si estamos en modo piano (optimiza recursos)
                        if(isPianoMode) await hands.send({image: video});
                        requestAnimationFrame(sendToMediaPipe);
                    }
                }
                sendToMediaPipe();
            });
        } catch (err) { alert("Necesitas dar permisos de cámara."); }
    }
});