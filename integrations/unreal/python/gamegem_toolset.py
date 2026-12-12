"""TurboMesh's own Unreal editor tools, offered through Unreal's MCP server.

Editor-only: nothing here is cooked into the packaged game. Unreal's bundled toolsets already
cover actors, Blueprints, materials and play-in-editor; this adds what the asset pipeline needs.
"""
import json
import os

import unreal

import toolset_registry
from toolset_registry.registration import Registration

TEXTURE_CHANNELS = {
    'BaseColor': ('MP_BASE_COLOR', 'SAMPLERTYPE_COLOR', 'TC_DEFAULT', True),
    'Metallic': ('MP_METALLIC', 'SAMPLERTYPE_MASKS', 'TC_MASKS', False),
    'Roughness': ('MP_ROUGHNESS', 'SAMPLERTYPE_MASKS', 'TC_MASKS', False),
    'Normal': ('MP_NORMAL', 'SAMPLERTYPE_NORMAL', 'TC_NORMALMAP', False),
}


def _require_game_path(path):
    if not path.startswith('/Game/') or '..' in path:
        raise ValueError(f'Content paths must start with /Game/: {path}')


def _import(source, folder, name, factory=None, options=None):
    if not os.path.isfile(source):
        raise FileNotFoundError(f'Source file not found: {source}')
    task = unreal.AssetImportTask()
    task.filename = source
    task.destination_path = folder
    task.destination_name = name
    task.replace_existing = True
    task.replace_existing_settings = True
    task.automated = True
    task.save = False
    if factory is not None:
        task.factory = factory
    if options is not None:
        task.options = options
    unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
    paths = [str(p) for p in task.get_editor_property('imported_object_paths')]
    if not paths:
        raise RuntimeError(f'Importing "{source}" produced no assets. See the Unreal log.')
    return [unreal.load_asset(p) for p in paths]


def _fbx_options(skeletal, import_materials):
    options = unreal.FbxImportUI()
    options.automated_import_should_detect_type = False
    options.import_mesh = True
    options.import_materials = import_materials
    options.import_textures = import_materials
    options.import_as_skeletal = skeletal
    kind = unreal.FBXImportType.FBXIT_SKELETAL_MESH if skeletal else unreal.FBXImportType.FBXIT_STATIC_MESH
    options.mesh_type_to_import = kind
    options.original_import_type = kind
    if skeletal:
        options.import_animations = True
        options.create_physics_asset = True
        data = options.skeletal_mesh_import_data
        options.anim_sequence_import_data.set_editor_property('convert_scene_unit', True)
    else:
        options.import_animations = False
        data = options.static_mesh_import_data
        data.set_editor_property('combine_meshes', True)
        data.set_editor_property('auto_generate_collision', True)
    # Blender writes metres in the FBX header; without this a 1 m object arrives 1 cm big.
    data.set_editor_property('convert_scene_unit', True)
    return options


def _build_material(folder, name, textures):
    tools = unreal.AssetToolsHelpers.get_asset_tools()
    path = f'{folder}/M_{name}'
    if unreal.EditorAssetLibrary.does_asset_exist(path):
        material = unreal.load_asset(path)
        unreal.MaterialEditingLibrary.delete_all_material_expressions(material)
    else:
        material = tools.create_asset(f'M_{name}', folder, unreal.Material, unreal.MaterialFactoryNew())
    imported = []
    for row, (channel, source) in enumerate(sorted(textures.items())):
        prop, sampler, compression, srgb = TEXTURE_CHANNELS[channel]
        texture = _import(source, folder, f'T_{name}_{channel}')[0]
        texture.set_editor_property('srgb', srgb)
        texture.set_editor_property('compression_settings', getattr(unreal.TextureCompressionSettings, compression))
        if channel == 'Normal':
            # Blender bakes OpenGL-style normals; Unreal expects the green channel the other way up.
            texture.set_editor_property('flip_green_channel', True)
        node = unreal.MaterialEditingLibrary.create_material_expression(
            material, unreal.MaterialExpressionTextureSample, -420, row * 280)
        node.set_editor_property('texture', texture)
        node.set_editor_property('sampler_type', getattr(unreal.MaterialSamplerType, sampler))
        output = 'RGB' if channel in ('BaseColor', 'Normal') else 'R'
        unreal.MaterialEditingLibrary.connect_material_property(node, output, getattr(unreal.MaterialProperty, prop))
        imported.append(texture.get_path_name())
    unreal.MaterialEditingLibrary.recompile_material(material)
    return material, imported


PLAYER_DIR = '/Game/Studio/Player'
PLAYER_BP = f'{PLAYER_DIR}/BP_StudioPlayer'
GAMEMODE_BP = f'{PLAYER_DIR}/BP_StudioGameMode'
INTERACTABLE_BP = f'{PLAYER_DIR}/BP_Interactable'
INPUT_DIR = f'{PLAYER_DIR}/Input'
WALK_SPEED = 400.0
SPRINT_SPEED = 700.0

# Short names the play test accepts for the starter character's actions.
INPUT_ACTIONS = {
    'move': ('IA_Move', 'AXIS2D'),
    'look': ('IA_Look', 'AXIS2D'),
    'jump': ('IA_Jump', 'BOOLEAN'),
    'sprint': ('IA_Sprint', 'BOOLEAN'),
    'interact': ('IA_Interact', 'BOOLEAN'),
}


def _blueprint_tools():
    # Imported when used: Unreal's toolsets load after this module.
    import editor_toolset.toolsets.actor as actor_tools
    import editor_toolset.toolsets.blueprint as blueprint_tools
    return blueprint_tools.BlueprintTools, actor_tools.ActorTools


class _Graph:
    """Places and wires nodes in one Blueprint graph."""

    def __init__(self, graph):
        self.tools, _ = _blueprint_tools()
        self.graph = graph

    def node(self, type_id, x, y, owner=None, **values):
        made = self.tools.create_node(self.graph, type_id, unreal.IntPoint(x, y), owner)
        for pin, value in values.items():
            self.tools.set_pin_value(self._pin(made, pin, False), str(value))
        return made

    def _pin(self, node, name, output):
        wanted = unreal.EdGraphPinDirection.EGPD_OUTPUT if output else unreal.EdGraphPinDirection.EGPD_INPUT
        for pin in node.list_all_pins():
            if str(pin.get_pin_name()) == name and pin.get_pin_direction() == wanted:
                return self.tools._pin_to_id(pin)
        names = [str(p.get_pin_name()) for p in node.list_all_pins()]
        raise RuntimeError(f'Node "{node.get_node_title()}" has no pin {name}. It has: {names}')

    def link(self, source, source_pin, target, target_pin):
        self.tools.connect_pins(self._pin(source, source_pin, True), self._pin(target, target_pin, False))

    def call(self, function_path, x, y):
        """A call to a function of a Blueprint, which may be too new for the editor's node list."""
        made = unreal.BlueprintGraphEditor.get_graph_editor(self.graph).add_call_function_node(function_path)
        if made is None:
            raise RuntimeError(f'Could not add a call to {function_path}.')
        made.set_node_pos(unreal.IntPoint(x, y))
        return made

    def facing(self, x, y):
        """Where the player is looking. A controller has a node of the same name, so the owner is given."""
        return self.node('Pawn|GetControlRotation', x, y, owner=unreal.Pawn.static_class())


def _input_assets():
    """Input actions and the mapping context for keyboard, mouse and gamepad."""
    tools = unreal.AssetToolsHelpers.get_asset_tools()
    actions = {}
    for short, (name, kind) in INPUT_ACTIONS.items():
        action = tools.create_asset(name, INPUT_DIR, unreal.InputAction, unreal.InputAction_Factory())
        action.set_editor_property('value_type', getattr(unreal.InputActionValueType, kind))
        actions[short] = action
    context = tools.create_asset('IMC_Player', INPUT_DIR, unreal.InputMappingContext, unreal.InputMappingContext_Factory())

    def swizzle():
        made = unreal.new_object(unreal.InputModifierSwizzleAxis, outer=context)
        made.set_editor_property('order', unreal.InputAxisSwizzle.YXZ)
        return made

    def negate(x=True, y=True):
        made = unreal.new_object(unreal.InputModifierNegate, outer=context)
        made.set_editor_property('x', x)
        made.set_editor_property('y', y)
        made.set_editor_property('z', False)
        return made

    def dead_zone():
        return unreal.new_object(unreal.InputModifierDeadZone, outer=context)

    def look_speed():
        made = unreal.new_object(unreal.InputModifierScalar, outer=context)
        made.set_editor_property('scalar', unreal.Vector(2.0, 2.0, 1.0))
        return made

    bindings = [
        ('move', 'W', [swizzle()]),
        ('move', 'S', [swizzle(), negate()]),
        ('move', 'A', [negate()]),
        ('move', 'D', []),
        ('move', 'Gamepad_Left2D', [dead_zone()]),
        # Moving the mouse up should look up.
        ('look', 'Mouse2D', [negate(x=False, y=True)]),
        ('look', 'Gamepad_Right2D', [dead_zone(), look_speed(), negate(x=False, y=True)]),
        ('jump', 'SpaceBar', []),
        ('jump', 'Gamepad_FaceButton_Bottom', []),
        ('sprint', 'LeftShift', []),
        ('sprint', 'Gamepad_LeftThumbstick', []),
        ('interact', 'E', []),
        ('interact', 'Gamepad_FaceButton_Left', []),
    ]
    mappings = []
    for short, key_name, modifiers in bindings:
        key = unreal.Key()
        key.set_editor_property('key_name', key_name)
        mapping = unreal.EnhancedActionKeyMapping()
        mapping.set_editor_property('action', actions[short])
        mapping.set_editor_property('key', key)
        mapping.set_editor_property('modifiers', modifiers)
        mappings.append(mapping)
    data = context.get_editor_property('default_key_mappings')
    data.set_editor_property('mappings', mappings)
    context.set_editor_property('default_key_mappings', data)
    return context


def _interactable():
    """The base class of everything the player can use: doors, keys, switches."""
    B, actors = _blueprint_tools()
    blueprint = B.create(PLAYER_DIR, 'BP_Interactable', unreal.Actor.static_class())
    actors.add_component(blueprint, unreal.StaticMeshComponent.static_class(), 'Mesh')
    event = B.add_event(blueprint, 'Interact')
    graph = _Graph(B.get_graph(blueprint, 'EventGraph'))
    say = graph.node('Development|PrintString', 320, 0, InString='Interacted')
    graph.link(event, 'then', say, 'execute')
    B.compile_blueprint(blueprint)
    return blueprint


def _player(context, third_person):
    B, actors = _blueprint_tools()
    blueprint = B.create(PLAYER_DIR, 'BP_StudioPlayer', unreal.Character.static_class())
    if third_person:
        arm = actors.add_component(blueprint, unreal.SpringArmComponent.static_class(), 'CameraArm')
        arm.set_editor_property('target_arm_length', 350.0)
        arm.set_editor_property('socket_offset', unreal.Vector(0.0, 40.0, 70.0))
        arm.set_editor_property('use_pawn_control_rotation', True)
        actors.add_component(arm, unreal.CameraComponent.static_class(), 'Camera')
    else:
        camera = actors.add_component(blueprint, unreal.CameraComponent.static_class(), 'Camera')
        camera.set_editor_property('relative_location', unreal.Vector(0.0, 0.0, 64.0))
        camera.set_editor_property('use_pawn_control_rotation', True)
    B.compile_blueprint(blueprint)

    defaults = unreal.get_default_object(blueprint.generated_class())
    defaults.set_editor_property('use_controller_rotation_yaw', not third_person)
    movement = defaults.get_editor_property('character_movement')
    movement.set_editor_property('max_walk_speed', WALK_SPEED)
    movement.set_editor_property('orient_rotation_to_movement', third_person)

    # What the interact button does: look 3 metres ahead and use what is there.
    function = B.add_function_graph(blueprint, 'TryInteract')
    interactable = f'{INTERACTABLE_BP}.BP_Interactable_C'
    use = _Graph(function)
    entry = B.find_nodes(function, entry_points_only=True)[0]
    location = use.node('Transformation|GetActorLocation', 0, 200)
    eye = use.node('Math|Vector|MakeVector', 0, 320, X=0, Y=0, Z=60)
    start = use.node('Utilities|Operators|Add', 260, 220)
    use.link(location, 'ReturnValue', start, 'A')
    use.link(eye, 'ReturnValue', start, 'B')
    rotation = use.facing(0, 440)
    forward = use.node('Math|Vector|GetForwardVector', 220, 440)
    use.link(rotation, 'ReturnValue', forward, 'InRot')
    reach = use.node('Math|Vector|MakeVector', 220, 540, X=300, Y=300, Z=300)
    ahead = use.node('Utilities|Operators|Multiply', 460, 460)
    use.link(forward, 'ReturnValue', ahead, 'A')
    use.link(reach, 'ReturnValue', ahead, 'B')
    end = use.node('Utilities|Operators|Add', 660, 360)
    use.link(start, 'ReturnValue', end, 'A')
    use.link(ahead, 'ReturnValue', end, 'B')
    trace = use.node('Collision|LineTraceByChannel', 880, 0)
    use.link(entry, 'then', trace, 'execute')
    use.link(start, 'ReturnValue', trace, 'Start')
    use.link(end, 'ReturnValue', trace, 'End')
    hit = use.node('Collision|BreakHitResult', 1180, 200)
    use.link(trace, 'OutHit', hit, 'Hit')
    # A class created moments ago is not in the editor's node list yet, so a general cast is
    # pointed at it and the call is added by its path.
    target = unreal.load_object(None, interactable)
    cast = use.node('Utilities|Casting|CastToActor', 1400, 0)
    B.retarget_node_class(cast, unreal.Actor.static_class(), target)
    use.link(trace, 'then', cast, 'execute')
    use.link(hit, 'HitActor', cast, 'Object')
    call = use.call(f'{interactable}:Interact', 1720, 0)
    use.link(cast, 'then', call, 'execute')
    use.link(cast, 'AsBP Interactable', call, 'self')
    B.compile_blueprint(blueprint, True)

    events = _Graph(B.get_graph(blueprint, 'EventGraph'))
    possessed = events.node('AddEvent|EventPossessed', 0, 600)
    controller = events.node('Utilities|Casting|CastToPlayerController', 300, 600)
    events.link(possessed, 'then', controller, 'execute')
    events.link(possessed, 'NewController', controller, 'Object')
    subsystem = events.node('PlayerController|LocalPlayerSubsystems|GetEnhancedInputLocalPlayerSubsystem', 600, 760)
    events.link(controller, 'AsPlayer Controller', subsystem, 'PlayerController')
    mapping = events.node('Input|AddMappingContext', 900, 600, MappingContext=context.get_path_name(), Priority=0)
    events.link(controller, 'then', mapping, 'execute')
    events.link(subsystem, 'ReturnValue', mapping, 'self')
    focus = events.node('Input|SetInputModeGameOnly', 1220, 600)
    events.link(mapping, 'then', focus, 'execute')
    events.link(controller, 'AsPlayer Controller', focus, 'PlayerController')

    move = events.node('Input|EnhancedActionEvents|IA_Move', 0, 1000)
    axes = events.node('Math|Vector2D|BreakVector2D', 300, 1160)
    events.link(move, 'ActionValue', axes, 'InVec')
    control = events.facing(0, 1300)
    parts = events.node('Math|Rotator|BreakRotator', 260, 1300)
    events.link(control, 'ReturnValue', parts, 'InRot')
    flat = events.node('Math|Rotator|MakeRotator', 520, 1300)
    events.link(parts, 'Yaw', flat, 'Yaw')
    ahead_dir = events.node('Math|Vector|GetForwardVector', 780, 1220)
    side_dir = events.node('Math|Vector|GetRightVector', 780, 1380)
    events.link(flat, 'ReturnValue', ahead_dir, 'InRot')
    events.link(flat, 'ReturnValue', side_dir, 'InRot')
    walk = events.node('Pawn|Input|AddMovementInput', 1040, 1000)
    strafe = events.node('Pawn|Input|AddMovementInput', 1340, 1000)
    events.link(move, 'Triggered', walk, 'execute')
    events.link(ahead_dir, 'ReturnValue', walk, 'WorldDirection')
    events.link(axes, 'Y', walk, 'ScaleValue')
    events.link(walk, 'then', strafe, 'execute')
    events.link(side_dir, 'ReturnValue', strafe, 'WorldDirection')
    events.link(axes, 'X', strafe, 'ScaleValue')

    look = events.node('Input|EnhancedActionEvents|IA_Look', 0, 1600)
    turn_by = events.node('Math|Vector2D|BreakVector2D', 300, 1760)
    events.link(look, 'ActionValue', turn_by, 'InVec')
    yaw = events.node('Pawn|Input|AddControllerYawInput', 620, 1600)
    pitch = events.node('Pawn|Input|AddControllerPitchInput', 920, 1600)
    events.link(look, 'Triggered', yaw, 'execute')
    events.link(turn_by, 'X', yaw, 'Val')
    events.link(yaw, 'then', pitch, 'execute')
    events.link(turn_by, 'Y', pitch, 'Val')

    jump = events.node('Input|EnhancedActionEvents|IA_Jump', 0, 2000)
    up = events.node('Character|Jump', 360, 1960)
    land = events.node('Character|StopJumping', 360, 2120)
    events.link(jump, 'Started', up, 'execute')
    events.link(jump, 'Completed', land, 'execute')

    sprint = events.node('Input|EnhancedActionEvents|IA_Sprint', 0, 2400)
    body = events.node('Variables|Character|GetCharacterMovement', 300, 2600)
    for output, speed, row in (('Started', SPRINT_SPEED, 2360), ('Completed', WALK_SPEED, 2520)):
        setter = events.node('Class|CharacterMovementComponent|SetMaxWalkSpeed', 620, row, MaxWalkSpeed=speed)
        events.link(sprint, output, setter, 'execute')
        events.link(body, 'CharacterMovement', setter, 'self')

    interact = events.node('Input|EnhancedActionEvents|IA_Interact', 0, 2900)
    attempt = events.call(f'{blueprint.generated_class().get_path_name()}:TryInteract', 360, 2900)
    events.link(interact, 'Started', attempt, 'execute')
    B.compile_blueprint(blueprint, True)
    return blueprint


def _use_in_open_level(game_mode):
    """Makes the open level play as the studio character, adding a start point if it has none."""
    world = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world()
    world.get_world_settings().set_editor_property('default_game_mode', game_mode.generated_class())
    actors = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    starts = [a for a in actors.get_all_level_actors() if isinstance(a, unreal.PlayerStart)]
    if not starts:
        actors.spawn_actor_from_class(unreal.PlayerStart, unreal.Vector(0.0, 0.0, 120.0))
    unreal.get_editor_subsystem(unreal.LevelEditorSubsystem).save_current_level()
    return {'level': world.get_path_name(), 'added_player_start': not starts}


def _vector_list(vector):
    return [round(float(vector.x), 1), round(float(vector.y), 1), round(float(vector.z), 1)]


class _InputScript:
    """Feeds input to the running game frame by frame and records what the player did."""

    def __init__(self, steps, watch):
        self.steps = steps
        self.watch = watch
        self.index = 0
        self.elapsed = 0.0
        self.report = {'state': 'running', 'steps': [], 'error': ''}
        self.current = None
        self.handle = unreal.register_slate_post_tick_callback(self.tick)

    def stop(self, state, error=''):
        if self.handle is not None:
            unreal.unregister_slate_post_tick_callback(self.handle)
            self.handle = None
            self.report['state'] = state
            self.report['error'] = error

    def _snapshot(self, world, pawn):
        rotation = pawn.get_control_rotation()
        seen = {
            'location': _vector_list(pawn.get_actor_location()),
            'look': {'yaw': round(float(rotation.yaw), 1), 'pitch': round(float(rotation.pitch), 1)},
        }
        if self.watch:
            actors = unreal.GameplayStatics.get_all_actors_of_class(world, unreal.Actor)
            found = {}
            for label in self.watch:
                match = next((a for a in actors if a.get_actor_label() == label), None)
                if match is None:
                    found[label] = 'not in the game'
                else:
                    turned = match.get_actor_rotation()
                    found[label] = {
                        'location': _vector_list(match.get_actor_location()),
                        'rotation': [round(float(turned.pitch), 1), round(float(turned.yaw), 1), round(float(turned.roll), 1)],
                        'hidden': bool(match.get_editor_property('hidden')),
                    }
            seen['watched'] = found
        return seen

    def tick(self, delta):
        try:
            self._advance(delta)
        except Exception as error:  # A failure here would otherwise repeat every frame.
            self.stop('failed', str(error))

    def _advance(self, delta):
        world = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_game_world()
        if world is None:
            return self.stop('failed', 'The game is not running.')
        pawn = unreal.GameplayStatics.get_player_pawn(world, 0)
        if pawn is None:
            return self.stop('failed', 'There is no player in the game. Does the level have a game mode and a player start?')
        if self.index >= len(self.steps):
            return self.stop('done')
        step = self.steps[self.index]
        if self.current is None:
            if 'place' in step:
                where = step['place']
                pawn.set_actor_location(unreal.Vector(*where['location']), False, True)
                controller = unreal.GameplayStatics.get_player_controller(world, 0)
                controller.set_control_rotation(unreal.Rotator(roll=0.0, pitch=where.get('pitch', 0.0), yaw=where.get('yaw', 0.0)))
            self.current = {'step': step, 'before': self._snapshot(world, pawn)}
            self.elapsed = 0.0
        if step.get('action'):
            action = unreal.load_asset(step['action'])
            if action is None:
                return self.stop('failed', f'No input action at {step["action"]}.')
            players = [s for s in unreal.ObjectIterator(unreal.EnhancedInputLocalPlayerSubsystem)
                       if not s.get_name().startswith('Default__')]
            if not players:
                return self.stop('failed', 'The running game has no local player input.')
            value = unreal.Vector(float(step.get('x', 1.0)), float(step.get('y', 0.0)), 0.0)
            for player in players:
                player.inject_input_vector_for_action(action, value, [], [])
        self.elapsed += delta
        if self.elapsed >= float(step.get('seconds', 0.5)):
            self.current['after'] = self._snapshot(world, pawn)
            self.report['steps'].append(self.current)
            self.current = None
            self.index += 1


_script = None


@unreal.uclass()
class GameGemTools(unreal.ToolsetDefinition):
    """TurboMesh studio tools: levels, importing Blender exports, the player and play tests."""

    @toolset_registry.tool_call
    @staticmethod
    def create_player(third_person: bool) -> str:
        """Creates a working player character (move, look, jump, sprint, interact) and uses it in
        the open level. Existing player assets are kept.

        Args:
            third_person: True for a camera behind the character, False for first person.

        Returns:
            JSON with the asset paths and controls.
        """
        made = not unreal.EditorAssetLibrary.does_asset_exist(PLAYER_BP)
        if made:
            context = _input_assets()
            _interactable()
            player = _player(context, third_person)
            B, _ = _blueprint_tools()
            game_mode = B.create(PLAYER_DIR, 'BP_StudioGameMode', unreal.GameModeBase.static_class())
            B.compile_blueprint(game_mode)
            unreal.get_default_object(game_mode.generated_class()).set_editor_property(
                'default_pawn_class', player.generated_class())
            if not unreal.EditorAssetLibrary.save_directory(PLAYER_DIR, only_if_is_dirty=False, recursive=True):
                raise RuntimeError('The player was created but could not be saved.')
        game_mode = unreal.load_asset(GAMEMODE_BP)
        if game_mode is None:
            raise RuntimeError(f'{PLAYER_BP} exists but {GAMEMODE_BP} does not. Delete the folder {PLAYER_DIR} and try again.')
        return json.dumps({
            'created': made,
            'player': PLAYER_BP,
            'game_mode': GAMEMODE_BP,
            'interactable_base': INTERACTABLE_BP,
            'input_actions': {short: f'{INPUT_DIR}/{name}' for short, (name, _) in INPUT_ACTIONS.items()},
            'controls': 'WASD or left stick: move. Mouse or right stick: look. Space: jump. Left Shift: sprint. E: interact.',
            **_use_in_open_level(game_mode),
        })

    @toolset_registry.tool_call
    @staticmethod
    def start_input_script(script_json: str) -> str:
        """Starts pressing controls in the running Play-In-Editor game.

        Args:
            script_json: JSON {"steps": [...], "watch": [actor labels]}. A step is
                {"action": input action path, "x": 0, "y": 1, "seconds": 1}, a wait
                {"seconds": 1}, or {"place": {"location": [x, y, z], "yaw": 0}, "seconds": 1}.

        Returns:
            JSON saying the script started.
        """
        global _script
        script = json.loads(script_json)
        if _script is not None:
            _script.stop('stopped')
        _script = _InputScript(script['steps'], script.get('watch', []))
        return json.dumps({'started': True})

    @toolset_registry.tool_call
    @staticmethod
    def input_script_result() -> str:
        """Progress and results of the latest input script.

        Returns:
            JSON with state (running, done, failed, stopped or none), per-step positions and errors.
        """
        return json.dumps(_script.report if _script else {'state': 'none', 'steps': [], 'error': ''})

    @toolset_registry.tool_call
    @staticmethod
    def stop_input_script() -> str:
        """Stops pressing controls.

        Returns:
            JSON confirming it stopped.
        """
        if _script is not None:
            _script.stop('stopped')
        return json.dumps({'stopped': True})

    @toolset_registry.tool_call
    @staticmethod
    def open_level(level_path: str) -> str:
        """Opens a level, creating it from the engine's default template if it does not exist, and saves it.

        Args:
            level_path: Content path such as /Game/Maps/Main.

        Returns:
            JSON with the level path and whether it was created.
        """
        _require_game_path(level_path)
        levels = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
        created = not unreal.EditorAssetLibrary.does_asset_exist(level_path)
        if created:
            ok = levels.new_level_from_template(level_path, '/Engine/Maps/Templates/Template_Default')
        else:
            ok = levels.load_level(level_path)
        if not ok:
            raise RuntimeError(f'Could not open the level {level_path}. See the Unreal log.')
        levels.save_current_level()
        return json.dumps({'level': level_path, 'created': created})

    @toolset_registry.tool_call
    @staticmethod
    def save_all() -> str:
        """Saves every modified level and asset.

        Returns:
            JSON saying whether everything was saved.
        """
        saved = unreal.EditorLoadingAndSavingUtils.save_dirty_packages(True, True)
        return json.dumps({'saved': bool(saved)})

    @toolset_registry.tool_call
    @staticmethod
    def import_model(source_file: str, folder: str, name: str, skeletal: bool, textures_json: str) -> str:
        """Imports an FBX exported by the studio, builds its material from baked textures, adds
        collision and LODs, saves, and reports what arrived.

        Args:
            source_file: Absolute path of the FBX file.
            folder: Destination content folder, such as /Game/Studio/Lantern.
            name: Asset name without prefix.
            skeletal: True for a skinned mesh with a skeleton and animations.
            textures_json: JSON object mapping BaseColor, Metallic, Roughness and Normal to image
                file paths. Pass {} to keep the materials stored in the FBX.

        Returns:
            JSON describing the imported mesh, size in centimetres, materials and animations.
        """
        _require_game_path(folder)
        textures = json.loads(textures_json or '{}')
        unknown = set(textures) - set(TEXTURE_CHANNELS)
        if unknown:
            raise ValueError(f'Unknown texture channels: {sorted(unknown)}')
        prefix = 'SK' if skeletal else 'SM'
        assets = _import(source_file, folder, f'{prefix}_{name}', factory=unreal.FbxFactory(),
                         options=_fbx_options(skeletal, not textures))
        mesh_class = unreal.SkeletalMesh if skeletal else unreal.StaticMesh
        mesh = next((a for a in assets if isinstance(a, mesh_class)), None)
        if mesh is None:
            raise RuntimeError(f'The file did not produce a {mesh_class.__name__}.')
        report = {'mesh': mesh.get_path_name(), 'type': mesh_class.__name__}

        if textures:
            material, report['textures'] = _build_material(folder, name, textures)
            report['material'] = material.get_path_name()
            if skeletal:
                slots = mesh.get_editor_property('materials')
                for slot in slots:
                    slot.set_editor_property('material_interface', material)
                mesh.set_editor_property('materials', slots)
            else:
                for index in range(len(mesh.get_editor_property('static_materials'))):
                    mesh.set_material(index, material)

        if skeletal:
            size = mesh.get_bounds().box_extent * 2.0
            skeleton = mesh.get_editor_property('skeleton')
            report['skeleton'] = skeleton.get_path_name() if skeleton else None
            registry = unreal.AssetRegistryHelpers.get_asset_registry()
            animations = []
            for data in registry.get_assets_by_path(folder, recursive=True):
                asset = data.get_asset()
                if isinstance(asset, unreal.AnimSequence):
                    animations.append({'path': asset.get_path_name(),
                                       'seconds': round(float(asset.get_play_length()), 3)})
            report['animations'] = animations
        else:
            box = mesh.get_bounding_box()
            size = box.max - box.min
            meshes = unreal.get_editor_subsystem(unreal.StaticMeshEditorSubsystem)
            report['triangles'] = mesh.get_num_triangles(0)
            # Distant copies only pay off on meshes with enough triangles to remove.
            if report['triangles'] >= 400:
                options = unreal.StaticMeshReductionOptions()
                options.auto_compute_lod_screen_size = True
                options.reduction_settings = [
                    unreal.StaticMeshReductionSettings(percent_triangles=p, screen_size=0.0) for p in (1.0, 0.5, 0.25)]
                meshes.set_lods(mesh, options)
            report['lods'] = meshes.get_lod_count(mesh)
            # The FBX importer does not reliably create collision, and without it players walk
            # through the mesh. Meshes that arrive with their own UCX_ shapes keep them.
            if meshes.get_simple_collision_count(mesh) + meshes.get_convex_collision_count(mesh) == 0:
                meshes.set_convex_decomposition_collisions(mesh, 6, 24, 100000)
            report['collision_shapes'] = (
                meshes.get_simple_collision_count(mesh) + meshes.get_convex_collision_count(mesh))
            if report['collision_shapes'] == 0:
                meshes.add_simple_collisions(mesh, unreal.ScriptCollisionShapeType.BOX)
                report['collision_shapes'] = meshes.get_simple_collision_count(mesh)

        report['size_cm'] = [round(float(size.x), 2), round(float(size.y), 2), round(float(size.z), 2)]
        if not unreal.EditorAssetLibrary.save_directory(folder, only_if_is_dirty=True, recursive=True):
            raise RuntimeError(f'Imported, but the folder {folder} could not be saved.')
        return json.dumps(report)


_registration = Registration([GameGemTools])


def register():
    if not _registration.register():
        raise RuntimeError('Unreal refused the toolset registration.')
