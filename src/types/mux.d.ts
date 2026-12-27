declare module 'mux.js' {
  export interface TransmuxSegment {
    initSegment?: Uint8Array;
    data: Uint8Array;
  }

  export class Transmuxer {
    constructor(options?: { keepOriginalTimestamps?: boolean; remux?: boolean });
    on(event: 'data', callback: (segment: TransmuxSegment) => void): void;
    on(event: 'done', callback: () => void): void;
    push(data: Uint8Array): void;
    flush(): void;
  }

  export const mp4: {
    Transmuxer: typeof Transmuxer;
  };

  const muxjs: {
    mp4: {
      Transmuxer: typeof Transmuxer;
    };
  };

  export default muxjs;
}
