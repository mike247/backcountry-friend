import { Widget } from "deck.gl";
import type { WidgetPlacement, WidgetProps } from "@deck.gl/core";
import { Action } from "@/reducers/actions";
import { ActionDispatch } from "react";

type LocateWidgetProps = WidgetProps & {
  dispatch: ActionDispatch<[action: Action]>;
  placement?: WidgetPlacement;
  viewId?: string | null;
};

class LocateWidget extends Widget<LocateWidgetProps> {
  static defaultProps: Required<LocateWidgetProps> = {
    ...Widget.defaultProps,
    id: "locate",
    dispatch: undefined!,
    placement: "top-left",
    viewId: null,
  };

  className = "deck-widget-locate";
  placement: WidgetPlacement = "top-left";
  button?: HTMLButtonElement;

  constructor(props: LocateWidgetProps) {
    super(props);
    this.setProps(this.props);
  }

  setProps(props: Partial<LocateWidgetProps>) {
    this.placement = props.placement ?? this.placement;
    this.viewId = props.viewId ?? this.viewId;
    super.setProps(props);
  }

  onRenderHTML(rootElement: HTMLElement) {
    rootElement.style.pointerEvents = "auto";
    if (!this.button) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "cursor-pointer";
      button.ariaLabel = "Locate me";
      button.style.background = "none";
      button.style.border = "none";
      button.style.padding = "0";
      button.addEventListener("click", () => {
        for (const viewId of this.viewIds) {
          this.locateMe(viewId);
        }
      });

      const icon = document.createElement("img");
      icon.src = "/icons/gps.svg";
      icon.alt = "";
      icon.width = 27;
      icon.height = 27;
      button.append(icon);

      rootElement.append(button);
      this.button = button;
    }
  }

  private locateMe(viewId: string) {
    if ("geolocation" in navigator) {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          const nextViewState = {
            ...this.getViewState(viewId),
            zoom: 13,
            pitch: 0,
            bearing: 0,
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
          };

          this.props.dispatch({
            type: "updateUserPosition",
            payload: {
              latitude: position.coords.latitude,
              longitude: position.coords.longitude,
            },
          });
          this.setViewState(viewId, nextViewState);
        },
        () => {},
        { maximumAge: 60 * 1000 }
      );
    } else {
      // do something useful
    }
  }
}

export default LocateWidget;
