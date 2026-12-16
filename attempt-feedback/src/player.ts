import type { Selection, View } from "./attempts";

// One instance per learner and lesson. Capture this closure when a recording starts.
export class Player {
  private generation = 0;
  private selected: View | null = null;

  get view(): Readonly<View> | null {
    return this.selected;
  }

  record() {
    this.selected = null;
    const generation = ++this.generation;
    return (ack: Selection) => {
      if (generation === this.generation && !this.selected) {
        this.selected = { ...ack, score: null };
      }
    };
  }

  receive(incoming: View) {
    if (this.selected?.job === incoming.job && this.selected.score === null) {
      this.selected = incoming;
    }
  }
}
