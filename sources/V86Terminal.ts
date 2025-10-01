import {FitAddon}                  from '@xterm/addon-fit';
import {WebglAddon}                from '@xterm/addon-webgl';
import xtermCss                    from '@xterm/xterm/css/xterm.css?raw';
import {Terminal as XTermTerminal} from '@xterm/xterm';
import wasmPath                    from 'v86/build/v86.wasm?url';
import {V86}                       from 'v86';

type EmulatorOptions = {
  biosUrl: string;
  vgaBiosUrl: string;
  bzImageUrl: string;

  hdSize: number;
  memorySize: number;
  vgaMemorySize: number;

  screenContainer: HTMLElement | null;
};

function makeEmulator({hdSize, memorySize, vgaMemorySize, biosUrl, vgaBiosUrl, bzImageUrl, screenContainer}: EmulatorOptions) {
  const hdBuffer = new ArrayBuffer(hdSize);

  const emulator = new V86({
    wasm_path: wasmPath,
    memory_size: memorySize,
    vga_memory_size: vgaMemorySize,

    bios: {
      url: biosUrl,
    },
    vga_bios: {
      url: vgaBiosUrl,
    },
    bzimage: {
      url: bzImageUrl,
    },

    hda: {
      buffer: hdBuffer,
      size: hdBuffer.byteLength,
    },

    net_device: {
      type: `virtio`,
      relay_url: `fetch`,
    },

    cmdline: `tsc=reliable mitigations=off random.trust_cpu=on`,
    disable_keyboard: true,
    disable_mouse: true,
    disable_speaker: true,
    filesystem: {},

    screen_container: screenContainer,

    autostart: true,
  });

  const listeners = new Set<(data: Uint8Array) => void>();

  emulator.add_listener(`serial0-output-byte`, (byte: number) => {
    listeners.forEach(fn => fn(Uint8Array.of(byte)));
  });

  return {
    onData: (fn: (data: Uint8Array) => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },

    write: (data: string) => {
      emulator.serial0_send(data);
    },

    destroy: () => {
      emulator.destroy();
      listeners.clear();
    },
  };
}

function makeTerminal() {
  const terminal = new XTermTerminal({
    cursorBlink: true,
    fontFamily: `FiraCodeNerdFont, monospace`,
    fontSize: 12,
    theme: {
      background: `#000000`,
      foreground: `#ffffff`,
      cursor: `#ffffff`,
      cursorAccent: `#000000`,
    },
  });

  window.terminal = terminal;

  const fitAddon = new FitAddon();
  terminal.loadAddon(fitAddon);

  const listeners = new Set<(data: string) => void>();

  terminal.onData(data => {
    listeners.forEach(fn => fn(data));
  });

  return {
    clear: () => {
      terminal.reset();
    },

    resize: () => {
      fitAddon.fit();
    },

    onData: (fn: (data: string) => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },

    write: (data: Uint8Array) => {
      terminal.write(data);
    },

    open: (container: HTMLDivElement | null) => {
      if (container) {
        terminal.open(container);
        fitAddon.fit();
      }

      return () => {
        terminal.dispose();
      };
    },
  };
}

class V86Terminal extends HTMLElement {
  static observedAttributes = [`bios-url`, `vga-bios-url`, `bzimage-url`];

  private terminalInstance = makeTerminal();
  private emulator: ReturnType<typeof makeEmulator> | null = null;

  private cleanupFunctions: Array<() => void> = [];
  private currentBzImageBlobUrl: string | null = null;

  constructor() {
    super();

    this.attachShadow({
      mode: `open`,
    });

    this.terminalInstance.onData(data => {
      this.emulator?.write(data);
    });

    this.setupDragAndDrop();
  }

  private setupDragAndDrop() {
    const handleDragOver = (e: DragEvent) => {
      e.preventDefault();
      e.dataTransfer!.dropEffect = `copy`;
      this.classList.add(`drag-over`);
    };

    const handleDragLeave = (e: DragEvent) => {
      e.preventDefault();
      this.classList.remove(`drag-over`);
    };

    const handleDrop = (e: DragEvent) => {
      e.preventDefault();
      this.classList.remove(`drag-over`);

      const files = e.dataTransfer?.files;
      if (!files || files.length === 0)
        return;

      const file = files[0];
      if (file) {
        this.handleFileUpload(file);
      }
    };

    this.addEventListener(`dragover`, handleDragOver);
    this.addEventListener(`dragleave`, handleDragLeave);
    this.addEventListener(`drop`, handleDrop);

    // Store cleanup functions
    this.cleanupFunctions.push(() => {
      this.removeEventListener(`dragover`, handleDragOver);
      this.removeEventListener(`dragleave`, handleDragLeave);
      this.removeEventListener(`drop`, handleDrop);
    });
  }

  private handleFileUpload(file: File) {
    // Clean up previous blob URL
    if (this.currentBzImageBlobUrl) {
      URL.revokeObjectURL(this.currentBzImageBlobUrl);
      this.currentBzImageBlobUrl = null;
    }

    // Create new blob URL
    this.currentBzImageBlobUrl = URL.createObjectURL(file);

    // Update the bzimage-url attribute, which will trigger attributeChangedCallback
    this.setAttribute(`bzimage-url`, this.currentBzImageBlobUrl);
  }

  private initializeEmulator() {
    if (this.emulator) {
      this.emulator.destroy();
      this.emulator = null;
    }

    const biosUrl = this.getAttribute(`bios-url`);
    const vgaBiosUrl = this.getAttribute(`vga-bios-url`);
    const bzImageUrl = this.getAttribute(`bzimage-url`);

    const hdSize = this.getAttribute(`hd-size`);
    const memorySize = this.getAttribute(`memory-size`);
    const vgaMemorySize = this.getAttribute(`vga-memory-size`);

    if (!biosUrl || !vgaBiosUrl || !bzImageUrl)
      return;

    this.emulator = makeEmulator({
      biosUrl,
      vgaBiosUrl,
      bzImageUrl,

      hdSize: hdSize ? parseInt(hdSize) : 32 * 1024 * 1024,
      memorySize: memorySize ? parseInt(memorySize) : 128 * 1024 * 1024,
      vgaMemorySize: vgaMemorySize ? parseInt(vgaMemorySize) : 8 * 1024 * 1024,

      screenContainer: this.shadowRoot!.querySelector(`.screen-container`)!,
    });

    this.terminalInstance.clear();

    // Set up data flow between emulator and terminal
    this.emulator.onData(data => {
      this.terminalInstance.write(data);
    });
  }

  attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null) {
    // Only reinitialize if the component is connected and the value actually changed
    if (this.isConnected && oldValue !== newValue) {
      this.initializeEmulator();
    }
  }

  connectedCallback() {
    this.shadowRoot!.innerHTML = `
      <style>
        * {
          box-sizing: border-box;
        }

        ${xtermCss}

        .xterm-viewport::-webkit-scrollbar {
          background-color: transparent;
          width: 14px;
        }

        .xterm-viewport::-webkit-scrollbar-thumb {
          background: #ffffff;
          border-radius: 5px;
        }
        
        .terminal-window {
          display: flex;
          flex-direction: column;
          width: 100%;
          height: 100%;
          padding: 0.5rem;
          padding-top: 0;
          background: #000000;
          border-radius: 0.5rem;
        }

        .title-bar {
          height: 2rem;
          display: flex;
          align-items: center;
          flex-shrink: 0;
        }

        .traffic-lights {
          display: flex;
          gap: 0.5rem;
        }

        .traffic-light {
          width: 0.75rem;
          height: 0.75rem;
          border-radius: 50%;
          cursor: pointer;
          transition: opacity 0.2s;
        }

        .traffic-light:hover {
          opacity: 0.8;
        }

        .traffic-light.red {
          background: #ef4444;
        }

        .traffic-light.yellow {
          background: #eab308;
        }

        .traffic-light.green {
          background: #22c55e;
        }

        .title {
          flex: 1;
          text-align: center;
          color: white;
          font-size: 0.875rem;
          font-weight: 500;
          font-family: system-ui, -apple-system, sans-serif;
        }

        .terminal-content {
          position: relative;
          flex: 1;
          width: 100%;
        }

        .screen-container {
          position: absolute;
          top: 0;
          left: 0;
          right: 0;
          bottom: 0;
          z-index: 1000;
        }

        #xterm-container {
          position: absolute;
          top: 0;
          left: 0;
          right: 0;
          bottom: 0;
        }
      </style>

      <div class="terminal-window">
        <div class="title-bar">
          <div class="traffic-lights">
            <div class="traffic-light red"></div>
            <div class="traffic-light yellow"></div>
            <div class="traffic-light green"></div>
          </div>
          <div class="title">Terminal</div>
        </div>
        <div class="terminal-content">
          <div id="xterm-container"></div>
        </div>
      </div>
    `;

    const resizeObserver = new ResizeObserver(() => {
      this.terminalInstance.resize();
    });

    const xtermContainer = this.shadowRoot!.querySelector(`#xterm-container`)! as HTMLDivElement;
    this.terminalInstance.open(xtermContainer);

    resizeObserver.observe(xtermContainer);

    // Initialize the emulator after the DOM is set up
    this.initializeEmulator();
  }

  disconnectedCallback() {
    this.cleanupFunctions.forEach(fn => fn());

    // Clean up the emulator
    if (this.emulator) {
      this.emulator.destroy();
      this.emulator = null;
    }

    // Clean up blob URL
    if (this.currentBzImageBlobUrl) {
      URL.revokeObjectURL(this.currentBzImageBlobUrl);
      this.currentBzImageBlobUrl = null;
    }
  }
}

customElements.define(`v86-terminal`, V86Terminal);

export {V86Terminal};
