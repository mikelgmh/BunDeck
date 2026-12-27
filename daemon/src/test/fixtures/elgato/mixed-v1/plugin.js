import streamDeck, { DialAction, SingletonAction } from "@elgato/streamdeck";

streamDeck.action("com.ld.mixed.tap").onKeyDown((ev) => {
  ev.action.setTitle("tap!");
});

class Knob extends DialAction {
  async onDialRotate(ev) {
    ev.action.setTitle(`knob ${ev.payload.ticks}`);
  }
  async onDialDown(ev) {
    ev.action.setTitle("knob-down");
  }
  async onDialUp(ev) {
    ev.action.setTitle("knob-up");
  }
}
streamDeck.action("com.ld.mixed.knob").register(new Knob());

streamDeck.connect();
void SingletonAction;
