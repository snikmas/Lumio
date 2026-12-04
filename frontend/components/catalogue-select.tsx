'use client'

import {useId} from 'react'
import {Select} from '@base-ui/react/select'
import {Check, ChevronDown} from 'lucide-react'
import styles from './discovery-workspace.module.css'

type Choice = {value: string; label: string}

/** Shared catalogue picker: Base UI supplies focus, typeahead and keyboard selection. */
export function CatalogueSelect({label, value, options, onChange, autoFocus, id}: {
  label: string
  value: string
  options: Choice[]
  onChange: (value: string) => void
  autoFocus?: boolean
  id?: string
}) {
  const generatedId = useId()
  const labelId = `${id || generatedId}-label`
  return <div className={styles.catalogueSelect}>
    <span id={labelId} className={styles.selectLabel}>{label}</span>
    <Select.Root value={value} onValueChange={next => onChange(next ?? '')} items={options}>
      <Select.Trigger id={id} aria-labelledby={labelId} className={styles.selectTrigger} autoFocus={autoFocus}>
        <Select.Value/><Select.Icon><ChevronDown size={15} aria-hidden/></Select.Icon>
      </Select.Trigger>
      <Select.Positioner className={styles.selectPositioner} sideOffset={6} align="start" alignItemWithTrigger={false}>
        <Select.Popup className={styles.selectPopup}>
          <Select.List className={styles.selectList}>{options.map(option =>
            <Select.Item key={option.value} value={option.value} className={styles.selectOption}>
              <Select.ItemText>{option.label}</Select.ItemText>
              <Select.ItemIndicator className={styles.selectIndicator}><Check size={15} aria-hidden/></Select.ItemIndicator>
            </Select.Item>)}</Select.List>
        </Select.Popup>
      </Select.Positioner>
    </Select.Root>
  </div>
}
