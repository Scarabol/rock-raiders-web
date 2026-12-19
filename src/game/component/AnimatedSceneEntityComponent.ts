import { AbstractGameComponent } from '../ECS'
import { AnimatedSceneEntity } from '../../scene/AnimatedSceneEntity'

export class AnimatedSceneEntityComponent extends AbstractGameComponent {
    syncPosition: boolean = true

    constructor(readonly sceneEntity: AnimatedSceneEntity) {
        super()
    }
}
