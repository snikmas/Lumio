'use client'

import {type CSSProperties, useEffect, useId, useRef, useState} from 'react'
import {X} from 'lucide-react'
import {countryLabel} from '@/lib/catalogue'
import {currentLanguage, t} from '@/lib/language'
// Natural Earth v5.1.1 Admin 0 map units (public domain). The 1:50m shapes
// for Hong Kong and Singapore supplement the 1:110m world and Europe views.
import geometry from './explore-destination-geometry.json'
import styles from './explore-destination-map.module.css'

type Point = readonly [number, number]
type LabelPosition = {anchor: Point; label: Point; wideLabel?: Point}
type Chart = {viewBox: string; land: string; destinations: Record<string, string>}

const worldLabels: Record<string, LabelPosition> = {
  Canada: {anchor: [22, 17], label: [20, 14]},
  'United States': {anchor: [22, 33], label: [25, 37], wideLabel: [23, 35]},
  Japan: {anchor: [87.3, 35], label: [89, 25]},
  'Hong Kong': {anchor: [81, 44], label: [66, 36], wideLabel: [75, 43]},
  Singapore: {anchor: [78, 59], label: [67, 56], wideLabel: [73, 61]},
  Australia: {anchor: [86, 76], label: [72, 76], wideLabel: [86, 76]},
  'New Zealand': {anchor: [96, 89], label: [83, 95], wideLabel: [90, 94]},
}

const europeLabels: Record<string, LabelPosition> = {
  'United Kingdom': {anchor: [30, 47], label: [21, 29]},
  Ireland: {anchor: [20, 49], label: [18, 51]},
  Netherlands: {anchor: [44, 52], label: [22, 71]},
  Switzerland: {anchor: [49, 67], label: [23, 90]},
  Finland: {anchor: [83, 23], label: [82, 11]},
  Sweden: {anchor: [62, 27], label: [82, 34]},
  Germany: {anchor: [53, 55], label: [82, 58]},
  Italy: {anchor: [57, 74], label: [80, 83]},
}

export default function ExploreDestinationMap({countries, country, onSelect, onClose}: {
  countries: string[]
  country: string
  onSelect: (country: string) => void
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const headingId = useId()
  const [hovered, setHovered] = useState('')
  const [focused, setFocused] = useState('')
  const covered = countries.map(value => ({
    value,
    name: countryLabel(value),
    // Resolve aliases by the same display labels the Country picker uses.
    key: Object.keys(geometry.world.destinations).find(name => countryLabel(name) === countryLabel(value)) ?? value,
  }))
  const active = hovered || focused

  useEffect(() => {
    const modal = dialog.current
    modal?.showModal()
    return () => { modal?.close() }
  }, [])

  function chart(data: Chart, labels: Record<string, LabelPosition>, european = false) {
    return <div className={european ? styles.europe : styles.world}>
      <svg className={styles.geometry} viewBox={data.viewBox} preserveAspectRatio="none" aria-hidden="true">
        <path className={styles.land} d={data.land}/>
        {Object.entries(data.destinations).map(([key, path]) => {
          const destination = covered.find(item => item.key === key)
          return <path key={key} d={path} className={destination ? styles.territory : styles.land}
            data-active={destination && active === destination.value || undefined}
            data-selected={destination && country === destination.value || undefined}
            onPointerEnter={destination ? event => { if (event.pointerType === 'mouse') setHovered(destination.value) } : undefined}
            onPointerLeave={destination ? () => setHovered('') : undefined}
            onClick={destination ? () => onSelect(destination.value) : undefined}/>
        })}
        {covered.map(({key, value}) => {
          const pin = labels[key]
          return pin && <g className={styles.pin} key={key} data-active={active === value || undefined}>
            <line className={pin.wideLabel ? styles.compactLine : undefined} x1={`${pin.anchor[0]}%`} y1={`${pin.anchor[1]}%`}
              x2={`${pin.label[0]}%`} y2={`${pin.label[1]}%`}/>
            {pin.wideLabel && <line className={styles.wideLine} x1={`${pin.anchor[0]}%`} y1={`${pin.anchor[1]}%`}
              x2={`${pin.wideLabel[0]}%`} y2={`${pin.wideLabel[1]}%`}/>}
            <circle cx={`${pin.anchor[0]}%`} cy={`${pin.anchor[1]}%`} r={3}/>
          </g>
        })}
      </svg>
      {covered.map(({key, name, value}) => {
        const pin = labels[key]
        if (!pin) return null
        return <button key={value} type="button"
          className={styles.label} aria-pressed={country === value} data-active={active === value || undefined}
          style={{
            '--label-x': `${pin.label[0]}%`, '--label-y': `${pin.label[1]}%`,
            '--wide-x': pin.wideLabel && `${pin.wideLabel[0]}%`,
            '--wide-y': pin.wideLabel && `${pin.wideLabel[1]}%`,
          } as CSSProperties}
          onPointerEnter={event => { if (event.pointerType === 'mouse') setHovered(value) }}
          onPointerLeave={() => setHovered('')}
          onFocus={() => { setHovered(''); setFocused(value) }} onBlur={() => setFocused('')}
          onClick={() => onSelect(value)}><span>{name}</span></button>
      })}
    </div>
  }

  const unmapped = covered.filter(({key}) => !worldLabels[key] && !europeLabels[key])

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby={headingId}
    onCancel={event => { event.preventDefault(); onClose() }}>
    <header className={styles.header}>
      <h2 id={headingId}>{t('留学目的地地图')}</h2>
      <button type="button" className={styles.close} aria-label={t('关闭')} onClick={onClose}><X size={20} aria-hidden="true"/></button>
    </header>
    {chart(geometry.world, worldLabels)}
    {covered.some(({key}) => europeLabels[key]) && <section className={styles.inset} aria-label={t('欧洲')}>
      <h3>{t('欧洲')}</h3>
      {chart(geometry.europe, europeLabels, true)}
    </section>}
    {unmapped.length > 0 && <div className={styles.additional}>
      <h3>{currentLanguage() === 'en' ? 'More destinations' : '更多目的地'}</h3>
      {unmapped.map(({name, value}) => <button type="button" key={value} aria-pressed={country === value} onClick={() => onSelect(value)}>{name}</button>)}
    </div>}
    <small className={styles.credit}>{currentLanguage()==='en'?'Map data from Natural Earth.':'地图数据来自 Natural Earth。'}</small>
  </dialog>
}
