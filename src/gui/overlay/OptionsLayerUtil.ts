import { ChangePreferences } from '../../event/GuiCommand'
import { MenuLayer } from './MenuLayer'
import { EventKey } from '../../event/EventKeyEnum'
import { SaveGameManager } from '../../resource/SaveGameManager'

const GAME_SPEED_MULTIPLIERS = [0.33333333, 0.66666667, 1, 1.33333333, 1.66666667, 2]

export function setupOptionsLayer(optionsLayer: MenuLayer, onRepeatBriefing: () => unknown) {
    const gameSpeedSlider = optionsLayer.itemsSlider[0]
    gameSpeedSlider.onValueChanged = (value) => {
        const gameSpeedIndex = Math.round(Math.max(0, Math.min(1, value)) * (GAME_SPEED_MULTIPLIERS.length - 1))
        SaveGameManager.preferences.gameSpeedMultiplier = GAME_SPEED_MULTIPLIERS[gameSpeedIndex]
        optionsLayer.publishEvent(new ChangePreferences())
    }
    const volumeSfxSlider = optionsLayer.itemsSlider[1]
    volumeSfxSlider.onValueChanged = (value) => {
        SaveGameManager.preferences.volumeSfx = value
        optionsLayer.publishEvent(new ChangePreferences())
    }
    const volumeMusicSlider = optionsLayer.itemsSlider[2]
    volumeMusicSlider.onValueChanged = (value) => {
        SaveGameManager.preferences.volumeMusic = value
        optionsLayer.publishEvent(new ChangePreferences())
    }
    const gameBrightnessSlider = optionsLayer.itemsSlider[3]
    gameBrightnessSlider.onValueChanged = (value) => {
        SaveGameManager.preferences.gameBrightness = value
        optionsLayer.publishEvent(new ChangePreferences())
    }
    const showHelpWindowCycle = optionsLayer.itemsCycle[0]
    showHelpWindowCycle.disabled = true // TODO Implement help window
    showHelpWindowCycle.onStateChanged = (state) => {
        SaveGameManager.preferences.hideHelpWindow = state
        optionsLayer.publishEvent(new ChangePreferences())
    }
    optionsLayer.itemsTrigger[0].onClick = () => onRepeatBriefing()

    function updateAllValues() {
        const multiplier = SaveGameManager.preferences.gameSpeedMultiplier
        const gameSpeedIndex = GAME_SPEED_MULTIPLIERS.reduce((closest, value, index) =>
            Math.abs(value - multiplier) < Math.abs(GAME_SPEED_MULTIPLIERS[closest] - multiplier) ? index : closest, 0)
        gameSpeedSlider.setValue(gameSpeedIndex / (GAME_SPEED_MULTIPLIERS.length - 1))
        volumeSfxSlider.setValue(SaveGameManager.preferences.volumeSfx)
        volumeMusicSlider.setValue(SaveGameManager.preferences.volumeMusic)
        gameBrightnessSlider.setValue(SaveGameManager.preferences.gameBrightness)
        showHelpWindowCycle.setState(SaveGameManager.preferences.hideHelpWindow)
    }

    updateAllValues()

    optionsLayer.registerEventListener(EventKey.COMMAND_CHANGE_PREFERENCES, () => updateAllValues())

    const show = optionsLayer.show.bind(optionsLayer)
    optionsLayer.show = () => {
        show()
        updateAllValues()
    }
}
