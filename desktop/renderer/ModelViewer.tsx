/** Orbitable preview of an exported GLB, including its animations. */
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

interface Control {
  play(name: string): void;
  wire(on: boolean): void;
  reset(): void;
  spin(on: boolean): void;
}

export function ModelViewer({ url }: { url: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState('Loading model…');
  const [clips, setClips] = useState<string[]>([]);
  const [clip, setClip] = useState('');
  const [wireframe, setWireframe] = useState(false);
  const [spin, setSpin] = useState(false);
  const [stats, setStats] = useState('');
  const control = useRef<Control | null>(null);

  useEffect(() => {
    const element = host.current!;
    let disposed = false;
    setStatus('Loading model…');
    setClips([]);
    setStats('');
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch (error) {
      setStatus(`3D preview is unavailable: ${(error as Error).message}`);
      return;
    }
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.9;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);
    element.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    // Image-based lighting makes metals and glossy surfaces read the way they will in an engine.
    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    const environment = pmrem.fromScene(room, 0.04).texture;
    scene.environment = environment;
    scene.environmentIntensity = 0.5;
    scene.add(new THREE.HemisphereLight(0xdde6ff, 0x2a2420, 0.25));
    const key = new THREE.DirectionalLight(0xffffff, 1.3);
    key.position.set(3, 5, 4);
    scene.add(key);
    const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 5000);
    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    orbit.autoRotateSpeed = 1.6;
    const timer = new THREE.Timer();
    let mixer: THREE.AnimationMixer | null = null;
    const home = { position: new THREE.Vector3(), target: new THREE.Vector3() };

    const resize = () => {
      const { clientWidth: width, clientHeight: height } = element;
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    resize();

    new GLTFLoader().load(
      url,
      (gltf) => {
        if (disposed) return;
        const model = gltf.scene;
        // LOD copies share the model's position; show only the full-detail mesh.
        model.traverse((node) => {
          if (/_LOD\d+$/.test(node.name)) node.visible = false;
        });
        let triangles = 0;
        model.traverse((node) => {
          if (node instanceof THREE.Mesh && node.visible) {
            const geometry = node.geometry as THREE.BufferGeometry;
            triangles += (geometry.index ? geometry.index.count : geometry.attributes.position!.count) / 3;
          }
        });
        scene.add(model);
        const box = new THREE.Box3().setFromObject(model);
        const size = box.getSize(new THREE.Vector3());
        const centre = box.getCenter(new THREE.Vector3());
        const radius = Math.max(size.length() / 2, 0.05);
        const distance = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov) / 2);
        camera.position.copy(centre).add(new THREE.Vector3(0.7, 0.4, 1).normalize().multiplyScalar(distance * 1.1));
        camera.near = radius / 100;
        camera.far = radius * 100;
        camera.updateProjectionMatrix();
        orbit.target.copy(centre);
        orbit.update();
        home.position.copy(camera.position);
        home.target.copy(centre);
        const grid = new THREE.GridHelper(Math.ceil(radius * 6), Math.ceil(radius * 6), 0x55584f, 0x33352f);
        grid.position.y = box.min.y;
        (grid.material as THREE.Material).transparent = true;
        (grid.material as THREE.Material).opacity = 0.5;
        scene.add(grid);
        mixer = new THREE.AnimationMixer(model);
        control.current = {
          play(name) {
            mixer!.stopAllAction();
            const found = THREE.AnimationClip.findByName(gltf.animations, name);
            if (found) mixer!.clipAction(found).play();
          },
          wire(on) {
            model.traverse((node) => {
              if (node instanceof THREE.Mesh) {
                for (const material of [node.material].flat()) (material as THREE.MeshStandardMaterial).wireframe = on;
              }
            });
          },
          reset() {
            camera.position.copy(home.position);
            orbit.target.copy(home.target);
            orbit.update();
          },
          spin(on) {
            orbit.autoRotate = on;
          },
        };
        setClips(gltf.animations.map((a) => a.name));
        setClip('');
        setWireframe(false);
        setSpin(false);
        setStats(`${Math.round(triangles).toLocaleString()} triangles · ${size.x.toFixed(2)} × ${size.z.toFixed(2)} × ${size.y.toFixed(2)} m`);
        setStatus('');
      },
      undefined,
      (error) => !disposed && setStatus(`Could not load the model: ${(error as Error).message}`),
    );

    renderer.setAnimationLoop((time) => {
      timer.update(time);
      mixer?.update(timer.getDelta());
      orbit.update();
      renderer.render(scene, camera);
    });

    return () => {
      disposed = true;
      control.current = null;
      observer.disconnect();
      renderer.setAnimationLoop(null);
      orbit.dispose();
      scene.traverse((node) => {
        if (node instanceof THREE.Mesh || node instanceof THREE.LineSegments) {
          node.geometry.dispose();
          for (const material of [node.material].flat()) {
            for (const value of Object.values(material)) if (value instanceof THREE.Texture) value.dispose();
            (material as THREE.Material).dispose();
          }
        }
      });
      environment.dispose();
      pmrem.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [url]);

  return (
    <div className="viewer">
      <div className="viewer-stage">
        {/* three.js owns this element; React must never render children into it. */}
        <div className="viewer-canvas" ref={host} />
        {status ? <div className="viewer-status">{status}</div> : null}
        {stats ? <div className="viewer-stats">{stats}</div> : null}
      </div>
      <div className="row viewer-tools">
        <label className="check">
          <input
            type="checkbox"
            checked={wireframe}
            onChange={(e) => {
              setWireframe(e.target.checked);
              control.current?.wire(e.target.checked);
            }}
          />
          Wireframe
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={spin}
            onChange={(e) => {
              setSpin(e.target.checked);
              control.current?.spin(e.target.checked);
            }}
          />
          Turntable
        </label>
        <button type="button" className="button button-quiet" onClick={() => control.current?.reset()}>
          Reset view
        </button>
        {clips.length > 0 && (
          <label>
            Animation{' '}
            <select
              value={clip}
              onChange={(e) => {
                setClip(e.target.value);
                control.current?.play(e.target.value);
              }}
            >
              <option value="">Rest pose</option>
              {clips.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
        )}
        <span className="muted small">Drag to rotate, scroll to zoom.</span>
      </div>
    </div>
  );
}

