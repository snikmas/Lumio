'use client'

import {useEffect, useLayoutEffect, useRef, useState} from 'react'
import CompanionArt from './companion-art'
import {ArrowRight, BookOpen, Compass, Search, GraduationCap} from 'lucide-react'
import {countryLabel} from '@/lib/catalogue'
import {useCatalogueRead} from '@/lib/use-catalogue'
import {UniversityListSchema} from '@/lib/response-schemas'
import {api} from '@/lib/workspace-api'
import styles from './first-visit.module.css'

const preference = 'lumio-welcome-dismissed'
type Choice = 'destination' | 'university'
type Props = {
  english: boolean
  dismiss: () => void
  onFunding: () => void
  onSearch: (country: string, query: string) => void
  onAsk: (prompt: string) => void
  onGuide: (chapter: 'direction' | 'programme') => void
}

async function destinations() {
  const schools = await api('/catalogue/universities', UniversityListSchema)
  return [...new Set(schools.map(school => school.country).filter(Boolean))]
}

function Destination({english, onPick}: {english: boolean; onPick: (country: string) => void}) {
  const {data, error, loading, load} = useCatalogueRead(destinations)
  const picker = useRef<HTMLSelectElement>(null)
  const retry = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  useEffect(() => {
    if (loading || !restoreFocus.current) return
    restoreFocus.current = false
    if (document.activeElement === document.body) {
      const next = picker.current ?? retry.current
      next?.focus()
    }
  }, [loading, data, error])
  const [country, setCountry] = useState('')
  const options = (data ?? []).slice().sort((a,b) => countryLabel(a).localeCompare(countryLabel(b)))
  if (error || data?.length === 0) return <p role="status">
    {english ? 'Destinations unavailable.' : '暂时无法加载目的地。'}
    <button ref={retry} disabled={loading} onClick={() => {
      restoreFocus.current = true
      void load()
    }}>{english ? 'Try again' : '重试'}</button>
  </p>
  return <form onSubmit={event => {event.preventDefault(); onPick(country)}}>
    <select ref={picker} aria-label={english ? 'Study destination' : '留学目的地'} value={country}
      onChange={event => setCountry(event.target.value)} disabled={!data}>
      <option value="">{english ? 'All destinations' : '所有目的地'}</option>
      {options.map(name => <option key={name} value={name}>{countryLabel(name)}</option>)}
    </select>
    <button className={styles.primary} disabled={!data || (!!country && !options.includes(country))}>
      {english ? 'Show universities' : '查看大学'}<ArrowRight size={15} aria-hidden/>
    </button>
  </form>
}

export function useWelcome(){
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    try { setVisible(localStorage.getItem(preference) !== 'yes') }
    catch (err) {
      if (!(err instanceof DOMException && err.name === 'SecurityError')) throw err
      setVisible(true)
    }
  }, [])
  function dismiss() {
    setVisible(false)
    try { localStorage.setItem(preference, 'yes') }
    catch (err) {
      if (!(err instanceof DOMException && ['SecurityError','QuotaExceededError'].includes(err.name))) throw err
    }
  }
  return {visible,dismiss}
}

export default function FirstVisit({english: en, onSearch, onAsk, onGuide, onFunding, dismiss}: Props) {
  const [step, setStep] = useState<Choice | null>(null)
  const [query, setQuery] = useState('')
  const title = useRef<HTMLHeadingElement>(null)
  const previousStep = useRef(step)
  useLayoutEffect(() => {
    if (previousStep.current !== step) title.current?.focus()
    previousStep.current = step
  }, [step])
  function browse(country: string, name: string) {
    dismiss()
    onSearch(country, name)
  }
  const heading = step === 'university' ? (en ? 'What do you have in mind?' : '你想申请哪里？')
    : step === 'destination' ? (en ? 'Where would you like to study?' : '你想去哪里留学？')
    : (en ? 'Where are you starting from?' : '从哪里开始？')
  return <section data-welcome className={styles.welcome} aria-labelledby="welcome-title">
    <div className={styles.heading}>
      <h2 ref={title} id="welcome-title" tabIndex={-1}>{heading}</h2>
      <button onClick={() => {
        if (step) setStep(null)
        else {
          dismiss()
          document.querySelector('main')?.focus({preventScroll:true})
        }
      }}>{step ? (en ? 'Back' : '返回') : (en ? 'Skip' : '跳过')}</button>
    </div>
    {!step && <>
      <p>{en ? 'Compare programmes and save your favourites. No documents needed.' : '比较项目并收藏心仪的选择。无需先上传文档。'}</p>
      <div className={styles.choices}>
        <button className={styles.primary} onClick={() => setStep('destination')}>
          <Compass size={16} aria-hidden/>{en ? 'I have a country in mind' : '我有目标国家'}
        </button>
        <button onClick={() => setStep('university')}><Search size={16} aria-hidden/>{en ? 'I know my university' : '我有目标大学'}</button>
        <button onClick={() => {dismiss(); onFunding()}}><GraduationCap size={16} aria-hidden/>{en ? 'I need a scholarship' : '我需要奖学金'}</button>
        <button onClick={() => onAsk(en ? 'I’m not sure where to study. Help me choose, one question at a time.' : '我还不确定去哪儿留学。请每次问我一个问题，帮我选择。')}>
          <CompanionArt/>{en ? 'Help me choose' : '帮我选择'}
        </button>
      </div>
    </>}
    {step === 'destination' && <Destination english={en} onPick={country => browse(country, '')}/>}
    {step === 'university' && <form onSubmit={event => {event.preventDefault(); if (query.trim()) browse('', query.trim())}}>
      <input type="search" maxLength={200} value={query} onChange={event => setQuery(event.target.value)}
        placeholder={en ? 'University or programme' : '大学或项目'} aria-label={en ? 'University or programme' : '大学或项目'}/>
      <button className={styles.primary} disabled={!query.trim()}>{en ? 'Find a match' : '搜索'}<ArrowRight size={15} aria-hidden/></button>
    </form>}
    <div className={styles.guides}>
      <BookOpen size={14} aria-hidden/>
      <button onClick={() => onGuide('direction')}>{en ? 'Before you start' : '开始之前'}</button>
      <button onClick={() => onGuide('programme')}>{en ? 'Choosing programmes' : '如何选择项目'}</button>
    </div>
  </section>
}
