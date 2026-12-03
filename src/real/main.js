import { mount } from 'svelte';
import RealApp from '../RealApp.svelte';
import '../app.css';

mount(RealApp, { target: document.getElementById('app') });
