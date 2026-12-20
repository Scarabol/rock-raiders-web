import { GuiHoverEvent, GuiPointerDownEvent, GuiPointerUpEvent } from '../event/GuiEvent'
import { Button } from './Button'

export class ToggleButton extends Button {
    toggleState: boolean = false

    override reset() {
        super.reset()
        this.toggleState = false
    }

    override startBlinking() {
        // Toggle buttons should not blink
    }

    override onPointerMove(event: GuiHoverEvent): void {
        const inRect = this.isInRect(event.sx, event.sy)
        if (inRect && !this.hover) this.onHoverStart()
        else if (!inRect && this.hover) this.onHoverEnd()
        if (!this.isInactive()) {
            event.hoverStateChanged = event.hoverStateChanged || this.hover !== inRect
            this.hover = inRect
            if (!this.hover && !this.toggleState) this.pressed = false
        }
        for (const child of this.children) child.onPointerMove(event)
    }

    override onPointerDown(event: GuiPointerDownEvent): boolean {
        if (this.isInactive()) return false
        const oldState = this.pressed
        if (this.isInRect(event.sx, event.sy) || this.toggleState) {
            if (!this.isClickAllowed()) {
                this.pressed = this.toggleState
            } else if (!this.pressed && this.onClick) {
                this.pressed = true
            }
        } else {
            this.pressed = false
        }
        let updated = this.pressed !== oldState
        for (const child of this.children) updated = child.onPointerDown(event) || updated
        if (updated) this.notifyRedraw()
        return updated
    }

    override onPointerUp(event: GuiPointerUpEvent): boolean {
        if (this.isInactive()) return false
        const oldState = this.pressed
        const inRect = this.isInRect(event.sx, event.sy)
        let updated = inRect && this.pressed && this.isClickAllowed()
        if (updated) {
            this.clicked(event)
            this.pressed = updated && this.toggleState
            this.hover = inRect
        } else if (!this.isClickAllowed()) {
            this.pressed = this.toggleState
        }
        for (const child of this.children) updated = child.onPointerUp(event) || updated
        updated = updated || this.pressed !== oldState
        if (updated) this.notifyRedraw()
        return updated
    }

    override clicked(event: GuiPointerDownEvent) {
        this.toggleState = !this.toggleState
        super.clicked(event)
    }

    override onPointerLeave(): boolean {
        return false
    }

    setToggleState(toggleState: boolean) {
        if (this.toggleState === toggleState && this.pressed === toggleState) return
        this.toggleState = toggleState
        this.pressed = toggleState
        this.notifyRedraw()
    }
}
